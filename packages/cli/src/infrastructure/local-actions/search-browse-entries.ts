/**
 * Bounded, asynchronous subtree search for remote folder browsing.
 *
 * Constraints this module guarantees:
 * - Asynchronous only (`node:fs/promises`, `node:os`); yields every SEARCH_LIMITS.yieldEvery dirs.
 * - Bounds: maxDepth 6, maxDirectories 20_000, timeBudgetMs 3_000, hardTimeoutMs 10_000.
 *   Hitting a bound returns partial results with `complete: false`.
 * - Skips dot-named entries unless `showHidden`; skips SKIP_DIR_NAMES directories (never matched,
 *   never descended); never follows or returns symbolic links; skips entries whose metadata
 *   cannot be read; skips names the backend would reject or paths over the path cap.
 * - Returns only entries of `input.kind`, ranked by tier (exact, prefix, substring), then depth,
 *   then natural name order, then full path. At most FOLDER_BROWSE_MAX_SEARCH_RESULTS results;
 *   `truncated` is true when more matched.
 * - Never falls back to an ancestor: a missing, non-directory or unreadable root is an error.
 * - Every failure becomes a result; the function never rejects.
 */

import { lstat, readdir, stat } from 'node:fs/promises';
import { platform } from 'node:os';
import { posix } from 'node:path';

import {
  FOLDER_BROWSE_MAX_FILTER_LENGTH,
  FOLDER_BROWSE_MAX_PATH_LENGTH,
  FOLDER_BROWSE_MAX_SEARCH_RESULTS,
  normalizeBrowsePath,
  type FolderBrowseSearchEntry,
  type FolderBrowseSearchKind,
} from '@workspace/shared/domain/folder-browse';

import {
  compareBrowseNames,
  isHiddenName,
  isUnlistableName,
  toBrowseErrorResult,
  unrefTimer,
  type BrowseErrorResult,
} from './folder-browse-fs.js';
import { SCAN_DEFAULTS, SKIP_DIR_NAMES } from './scan-repositories.js';

export interface SearchBrowseEntriesInput {
  /** Normalized absolute POSIX path. The root is not filtered by SKIP_DIR_NAMES or dot-name. */
  rootPath: string;
  /** Trimmed, non-empty, at most FOLDER_BROWSE_MAX_FILTER_LENGTH. */
  query: string;
  showHidden: boolean;
  kind: FolderBrowseSearchKind;
}

export type SearchBrowseEntriesResult =
  | {
      kind: 'search';
      results: FolderBrowseSearchEntry[];
      complete: boolean;
      truncated: boolean;
    }
  | BrowseErrorResult;

// fallow-ignore-next-line unused-export
export const SEARCH_LIMITS = {
  maxDepth: SCAN_DEFAULTS.maxDepth, // 6
  maxDirectories: SCAN_DEFAULTS.maxDirectories, // 20_000
  timeBudgetMs: 3_000,
  hardTimeoutMs: 10_000,
  yieldEvery: SCAN_DEFAULTS.yieldEvery, // 200
  maxResults: FOLDER_BROWSE_MAX_SEARCH_RESULTS, // 10
} as const;

export interface SearchBrowseEntriesOptions {
  now?: () => number;
  maxDepth?: number;
  maxDirectories?: number;
  timeBudgetMs?: number;
}

/** The subset of `fs.Dirent` the walk reads. */
interface DirentLike {
  name: string;
  isDirectory: () => boolean;
  isFile: () => boolean;
}

interface SearchBounds {
  maxDepth: number;
  maxDirectories: number;
  timeBudgetMs: number;
  yieldEvery: number;
  maxResults: number;
  now: () => number;
}

interface QueueItem {
  directory: string;
  depth: number;
}

interface Candidate {
  tier: number;
  depth: number;
  name: string;
  entry: FolderBrowseSearchEntry;
}

type PreparedSearch =
  { ok: true; rootPath: string; needle: string } | { ok: false; result: BrowseErrorResult };

interface SearchContext {
  rootPath: string;
  needle: string;
  showHidden: boolean;
  kind: FolderBrowseSearchKind;
  bounds: SearchBounds;
  startedAt: number;
  isAborted: () => boolean;
  queue: QueueItem[];
  candidates: Candidate[];
  complete: boolean;
  directoriesScanned: number;
}

function timeoutResult(path: string): BrowseErrorResult {
  return {
    kind: 'error',
    code: 'TIMEOUT',
    message: `Search did not finish within ${SEARCH_LIMITS.hardTimeoutMs} ms`,
    path,
  };
}

/** Trimmed, lower-cased needle, or null when the query is empty or over the cap. */
function normalizeNeedle(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > FOLDER_BROWSE_MAX_FILTER_LENGTH) return null;
  return trimmed;
}

function compareCodepoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Search relevance: exact name, then prefix, then substring. */
function tierOf(nameLower: string, needle: string): number {
  if (nameLower === needle) return 0;
  return nameLower.startsWith(needle) ? 1 : 2;
}

function compareCandidates(left: Candidate, right: Candidate): number {
  if (left.tier !== right.tier) return left.tier - right.tier;
  if (left.depth !== right.depth) return left.depth - right.depth;
  const byName = compareBrowseNames(left.name, right.name);
  if (byName !== 0) return byName;
  return compareCodepoint(left.entry.path, right.entry.path);
}

/** Metadata for one matched entry. Null when `lstat` fails or the time cannot be stored. */
async function toCandidate(
  childPath: string,
  name: string,
  kind: FolderBrowseSearchKind,
  tier: number,
  depth: number
): Promise<Candidate | null> {
  let stats;
  try {
    stats = await lstat(childPath);
  } catch {
    return null;
  }
  const modifiedAt = modifiedAtOf(stats.mtimeMs);
  if (modifiedAt === null) return null;
  return {
    tier,
    depth,
    name,
    entry: {
      name,
      path: childPath,
      parentPath: posix.dirname(childPath),
      kind,
      createdAt: createdAtOf(stats.birthtimeMs),
      modifiedAt,
    },
  };
}

/** `mtimeMs` as an integer epoch, or null when it cannot be stored. */
function modifiedAtOf(mtimeMs: number): number | null {
  const modifiedAt = Math.trunc(mtimeMs);
  return Number.isFinite(modifiedAt) && modifiedAt >= 0 ? modifiedAt : null;
}

/** `birthtimeMs` as an integer epoch, or null when the filesystem reports no birth time. */
function createdAtOf(birthtimeMs: number): number | null {
  return Number.isFinite(birthtimeMs) && birthtimeMs > 0 ? Math.trunc(birthtimeMs) : null;
}

/** Visit one directory entry: enqueue subdirectories and collect matching candidates. */
// fallow-ignore-next-line complexity
async function visitEntry(
  ctx: SearchContext,
  dir: string,
  depth: number,
  entry: DirentLike
): Promise<void> {
  const name = entry.name;
  if (!ctx.showHidden && isHiddenName(name)) return;
  const isDirectory = entry.isDirectory();
  if (!isDirectory && !entry.isFile()) return;
  if (isDirectory && SKIP_DIR_NAMES.has(name)) return;
  if (depth > ctx.bounds.maxDepth) {
    ctx.complete = false;
    return;
  }

  const childPath = posix.join(dir, name);
  if (isDirectory) ctx.queue.push({ directory: childPath, depth });

  const kind: FolderBrowseSearchKind = isDirectory ? 'folder' : 'file';
  const nameLower = name.toLowerCase();
  if (kind !== ctx.kind || !nameLower.includes(ctx.needle)) return;
  if (isUnlistableName(name) || childPath.length > FOLDER_BROWSE_MAX_PATH_LENGTH) return;

  const candidate = await toCandidate(childPath, name, kind, tierOf(nameLower, ctx.needle), depth);
  if (candidate !== null) ctx.candidates.push(candidate);
}

/** Finish when the walk is aborted, hit a bound, or inspected every queued directory. */
function stopAtBound(ctx: SearchContext): boolean {
  const outOfTime = ctx.bounds.now() - ctx.startedAt >= ctx.bounds.timeBudgetMs;
  if (!outOfTime && ctx.directoriesScanned < ctx.bounds.maxDirectories) return false;
  ctx.complete = false;
  return true;
}

/** Breadth-first walk. Returns a result when the walk aborts, or null when it finishes. */
// fallow-ignore-next-line complexity
async function walk(ctx: SearchContext): Promise<SearchBrowseEntriesResult | null> {
  for (let head = 0; head < ctx.queue.length; head += 1) {
    if (ctx.isAborted()) return timeoutResult(ctx.rootPath);
    if (stopAtBound(ctx)) break;
    const current = ctx.queue[head];
    ctx.directoriesScanned += 1;
    if (ctx.directoriesScanned % ctx.bounds.yieldEvery === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    let entries: DirentLike[];
    try {
      entries = await readdir(current.directory, { withFileTypes: true });
    } catch (error) {
      if (current.depth === 0) return toBrowseErrorResult(error, ctx.rootPath);
      continue;
    }
    entries.sort((left, right) => compareCodepoint(left.name, right.name));
    for (const entry of entries) {
      if (ctx.isAborted()) return timeoutResult(ctx.rootPath);
      await visitEntry(ctx, current.directory, current.depth + 1, entry);
    }
  }
  return null;
}

/** Rank the matches, cap them, and report whether the cap cut the list. */
function finalize(ctx: SearchContext): SearchBrowseEntriesResult {
  const sorted = [...ctx.candidates].sort(compareCandidates);
  return {
    kind: 'search',
    results: sorted.slice(0, ctx.bounds.maxResults).map((candidate) => candidate.entry),
    complete: ctx.complete,
    truncated: sorted.length > ctx.bounds.maxResults,
  };
}

/** Stat the root, walk its subtree, and rank the matches. */
async function searchOnce(
  input: SearchBrowseEntriesInput,
  rootPath: string,
  needle: string,
  bounds: SearchBounds,
  isAborted: () => boolean
): Promise<SearchBrowseEntriesResult> {
  let rootStats;
  try {
    rootStats = await stat(rootPath);
  } catch (error) {
    return toBrowseErrorResult(error, rootPath);
  }
  if (!rootStats.isDirectory()) {
    return {
      kind: 'error',
      code: 'READ_FAILED',
      message: 'Search root is not a directory',
      path: rootPath,
    };
  }

  const ctx: SearchContext = {
    rootPath,
    needle,
    showHidden: input.showHidden,
    kind: input.kind,
    bounds,
    startedAt: bounds.now(),
    isAborted,
    queue: [{ directory: rootPath, depth: 0 }],
    candidates: [],
    complete: true,
    directoriesScanned: 0,
  };
  const aborted = await walk(ctx);
  if (aborted !== null) return aborted;
  return finalize(ctx);
}

/** Validate the platform, the root path, and the query before any filesystem read. */
function prepareSearch(input: SearchBrowseEntriesInput): PreparedSearch {
  if (platform() === 'win32') {
    return {
      ok: false,
      result: {
        kind: 'error',
        code: 'UNSUPPORTED_PLATFORM',
        message: 'Folder search requires a POSIX platform',
        path: input.rootPath,
      },
    };
  }

  let rootPath: string;
  try {
    rootPath = normalizeBrowsePath(input.rootPath);
  } catch (error) {
    return { ok: false, result: toBrowseErrorResult(error, input.rootPath) };
  }

  const needle = normalizeNeedle(input.query);
  if (needle === null) {
    return {
      ok: false,
      result: {
        kind: 'error',
        code: 'READ_FAILED',
        message: `Search query must be 1 to ${FOLDER_BROWSE_MAX_FILTER_LENGTH} characters`,
        path: input.rootPath,
      },
    };
  }
  return { ok: true, rootPath, needle };
}

/** Search bounds: SEARCH_LIMITS, with the test overrides applied. */
const DEFAULT_BOUNDS = {
  maxDepth: SEARCH_LIMITS.maxDepth,
  maxDirectories: SEARCH_LIMITS.maxDirectories,
  timeBudgetMs: SEARCH_LIMITS.timeBudgetMs,
  yieldEvery: SEARCH_LIMITS.yieldEvery,
  maxResults: SEARCH_LIMITS.maxResults,
} as const;

function resolveBounds(options: SearchBrowseEntriesOptions): SearchBounds {
  return { ...DEFAULT_BOUNDS, ...options, now: options.now ?? Date.now };
}

/** Searches one subtree for entries matching `input.query`. Never rejects. */
export async function searchBrowseEntries(
  input: SearchBrowseEntriesInput,
  options: SearchBrowseEntriesOptions = {}
): Promise<SearchBrowseEntriesResult> {
  const prepared = prepareSearch(input);
  if (!prepared.ok) return prepared.result;

  const bounds = resolveBounds(options);
  let aborted = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<SearchBrowseEntriesResult>((resolve) => {
    const handle = setTimeout(() => {
      aborted = true;
      resolve(timeoutResult(prepared.rootPath));
    }, SEARCH_LIMITS.hardTimeoutMs);
    unrefTimer(handle);
    timer = handle;
  });

  try {
    return await Promise.race([
      searchOnce(input, prepared.rootPath, prepared.needle, bounds, () => aborted).catch(
        (error: unknown) => toBrowseErrorResult(error, prepared.rootPath)
      ),
      timeout,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
