import { isValidAttachmentFilename } from './file-attachment';

export const CODESKETCH_MAX_NAME_LENGTH = 64;
export const CODESKETCH_MAX_PATH_LENGTH = 200;
export const CODESKETCH_MAX_ENTRIES = 100;
export const CODESKETCH_MAX_CONTENT_CHARS = 131_072;
export const CODESKETCH_MAX_MESSAGE_CHARS = 262_144;
export const CODESKETCH_MAX_PER_MESSAGE = 10;
export const CODESKETCH_MAX_DRAFTS_PER_OWNER = 50;
export const CODESKETCH_DEFAULT_NAME = 'Untitled codesketch';

export interface CodeSketchFile {
  path: string;
  content: string;
}
export type CodeSketchEntry =
  { kind: 'file'; path: string; content: string } | { kind: 'folder'; path: string };
export interface CodeSketchSnapshot {
  name: string;
  files: CodeSketchFile[];
}

export type CodeSketchInvalidReason =
  | 'empty_name'
  | 'name_too_long'
  | 'invalid_name'
  | 'invalid_path'
  | 'path_too_long'
  | 'duplicate_path'
  | 'file_parent'
  | 'too_many_entries'
  | 'too_large'
  | 'null_byte';
export type CodeSketchValidation = { ok: true } | { ok: false; reason: CodeSketchInvalidReason };

/** First failed check in table order, or null when every check passes. */
function firstFailure(
  checks: readonly (readonly [failed: boolean, reason: CodeSketchInvalidReason])[]
): CodeSketchInvalidReason | null {
  for (const [failed, reason] of checks) {
    if (failed) return reason;
  }
  return null;
}

function toValidation(reason: CodeSketchInvalidReason | null): CodeSketchValidation {
  return reason ? { ok: false, reason } : { ok: true };
}

export function validateCodeSketchName(name: string): CodeSketchValidation {
  const trimmed = name.trim();
  return toValidation(
    firstFailure([
      [trimmed.length === 0, 'empty_name'],
      [trimmed.length > CODESKETCH_MAX_NAME_LENGTH, 'name_too_long'],
      [trimmed.includes('\u0000'), 'null_byte'],
      [!isValidAttachmentFilename(trimmed), 'invalid_name'],
    ])
  );
}

function entryPathFailure(path: string): CodeSketchInvalidReason | null {
  const pathFailure = firstFailure([
    [path.length === 0, 'invalid_path'],
    [path.length > CODESKETCH_MAX_PATH_LENGTH, 'path_too_long'],
    [path.startsWith('/'), 'invalid_path'],
    [path.endsWith('/'), 'invalid_path'],
  ]);
  if (pathFailure) return pathFailure;
  for (const segment of path.split('/')) {
    const segmentFailure = firstFailure([
      [segment.length === 0, 'invalid_path'],
      [segment.length > CODESKETCH_MAX_NAME_LENGTH, 'path_too_long'],
      [!isValidAttachmentFilename(segment), 'invalid_path'],
    ]);
    if (segmentFailure) return segmentFailure;
  }
  return null;
}

function entryContentFailure(entry: CodeSketchEntry): CodeSketchInvalidReason | null {
  if (entry.kind !== 'file') return null;
  return entry.content.includes('\u0000') ? 'null_byte' : null;
}

/** Accumulates the duplicate and total-size checks across one entries scan. */
interface EntryScanState {
  seenPaths: Set<string>;
  totalChars: number;
}

function addEntryContentChars(entry: CodeSketchEntry, state: EntryScanState): void {
  if (entry.kind === 'file') state.totalChars += entry.content.length;
}

function scanEntry(entry: CodeSketchEntry, state: EntryScanState): CodeSketchInvalidReason | null {
  const failure = entryPathFailure(entry.path) ?? entryContentFailure(entry);
  if (failure) return failure;
  if (state.seenPaths.has(entry.path)) return 'duplicate_path';
  state.seenPaths.add(entry.path);
  addEntryContentChars(entry, state);
  return null;
}

function scanEntries(
  entries: readonly CodeSketchEntry[],
  state: EntryScanState
): CodeSketchInvalidReason | null {
  for (const entry of entries) {
    const failure = scanEntry(entry, state);
    if (failure) return failure;
  }
  return null;
}

function totalContentFailure(state: EntryScanState): CodeSketchInvalidReason | null {
  return state.totalChars > CODESKETCH_MAX_CONTENT_CHARS ? 'too_large' : null;
}

function fileParentFailureForEntry(
  entry: CodeSketchEntry,
  filePaths: readonly string[]
): CodeSketchInvalidReason | null {
  for (const filePath of filePaths) {
    if (entry.path === filePath) continue;
    if (entry.path.startsWith(filePath + '/')) return 'file_parent';
  }
  return null;
}

function fileParentFailure(entries: readonly CodeSketchEntry[]): CodeSketchInvalidReason | null {
  const filePaths = entries.filter((e) => e.kind === 'file').map((e) => e.path);
  for (const entry of entries) {
    const failure = fileParentFailureForEntry(entry, filePaths);
    if (failure) return failure;
  }
  return null;
}

export function validateCodeSketchEntries(
  entries: readonly CodeSketchEntry[]
): CodeSketchValidation {
  const state: EntryScanState = { seenPaths: new Set<string>(), totalChars: 0 };
  const failure =
    firstFailure([[entries.length > CODESKETCH_MAX_ENTRIES, 'too_many_entries']]) ??
    scanEntries(entries, state) ??
    totalContentFailure(state) ??
    fileParentFailure(entries);
  return toValidation(failure);
}

export function codeSketchFiles(entries: readonly CodeSketchEntry[]): CodeSketchFile[] {
  const files: CodeSketchFile[] = [];
  for (const e of entries) {
    if (e.kind === 'file') files.push({ path: e.path, content: e.content });
  }
  return files;
}

export function codeSketchContentChars(files: readonly CodeSketchFile[]): number {
  let total = 0;
  for (const f of files) total += f.content.length;
  return total;
}

export function codeSketchEntriesFromFiles(files: readonly CodeSketchFile[]): CodeSketchEntry[] {
  const folders = new Set<string>();
  const entries: CodeSketchEntry[] = [];
  for (const file of files) {
    const parts = file.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folderPath = parts.slice(0, i).join('/');
      if (!folders.has(folderPath)) {
        folders.add(folderPath);
        entries.push({ kind: 'folder' as const, path: folderPath });
      }
    }
    entries.push({ kind: 'file' as const, path: file.path, content: file.content });
  }
  return entries;
}

export function codeSketchCopyName(name: string): string {
  const base = name.trim() || CODESKETCH_DEFAULT_NAME;
  const suffix = ' (copy)';
  const maxBase = CODESKETCH_MAX_NAME_LENGTH - suffix.length;
  const truncated = base.length > maxBase ? base.slice(0, maxBase) : base;
  return `${truncated}${suffix}`;
}
