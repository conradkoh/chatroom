import type { CodeSketchEntry } from '@workspace/shared/domain/codesketch';
import { isValidAttachmentFilename } from '@workspace/shared/domain/file-attachment';

export interface CodeSketchTreeRow {
  path: string;
  name: string;
  kind: 'file' | 'folder';
  depth: number;
  parentPath: string | null;
}

export type CodeSketchTreeError = 'empty_name' | 'invalid_name' | 'duplicate_name';

export type CodeSketchTreeResult =
  { ok: true; entries: CodeSketchEntry[] } | { ok: false; error: CodeSketchTreeError };

export function parentPathOf(path: string): string | null {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? null : path.slice(0, idx);
}
function entryNameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}
/** Join a parent folder path (or null for root) with one path segment. */
export function joinEntryPath(parentPath: string | null, name: string): string {
  return parentPath ? `${parentPath}/${name}` : name;
}
/** True when `path` is `ancestor` itself or lives inside it. */
export function isPathInside(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(ancestor + '/');
}
/** Path an entry gets when its last segment is renamed to `newName`. */
export function renamedEntryPath(path: string, newName: string): string {
  return joinEntryPath(parentPathOf(path), newName.trim());
}
/**
 * Selection after a rename: the renamed entry and selections inside it
 * follow the new path; any other selection stays unchanged.
 */
export function remapSelectionAfterRename(
  selectedPath: string | null,
  oldPath: string,
  newPath: string
): string | null {
  if (selectedPath === null || !isPathInside(selectedPath, oldPath)) return selectedPath;
  return newPath + selectedPath.slice(oldPath.length);
}
function validateSegmentName(name: string): CodeSketchTreeError | null {
  if (name.trim().length === 0) return 'empty_name';
  const trimmed = name.trim();
  if (trimmed.length > 64 || !isValidAttachmentFilename(trimmed)) return 'invalid_name';
  return null;
}
function hasDuplicateSibling(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null,
  name: string,
  excludePath?: string
): boolean {
  return entries.some(
    (e) =>
      e.path !== excludePath && parentPathOf(e.path) === parentPath && entryNameOf(e.path) === name
  );
}

function indexEntriesByParent(
  entries: readonly CodeSketchEntry[]
): Map<string | null, CodeSketchEntry[]> {
  const childrenByParent = new Map<string | null, CodeSketchEntry[]>();
  const addChild = (entry: CodeSketchEntry) => {
    const parent = parentPathOf(entry.path);
    const list = childrenByParent.get(parent) ?? [];
    list.push(entry);
    childrenByParent.set(parent, list);
  };
  entries.forEach(addChild);
  // Also include implicit folders that may not have explicit entries.
  const seen = new Set(entries.map((e) => e.path));
  const addAncestors = (entry: CodeSketchEntry) => {
    let parent = parentPathOf(entry.path);
    while (parent) {
      if (!seen.has(parent)) {
        seen.add(parent);
        addChild({ kind: 'folder', path: parent });
      }
      parent = parentPathOf(parent);
    }
  };
  entries.forEach(addAncestors);
  return childrenByParent;
}

function compareEntries(a: CodeSketchEntry, b: CodeSketchEntry): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
  return entryNameOf(a.path).localeCompare(entryNameOf(b.path));
}

export function buildTreeRows(entries: readonly CodeSketchEntry[]): CodeSketchTreeRow[] {
  const rows: CodeSketchTreeRow[] = [];
  const childrenByParent = indexEntriesByParent(entries);
  const visit = (parent: string | null, depth: number) => {
    const children = (childrenByParent.get(parent) ?? []).slice().sort(compareEntries);
    for (const child of children) {
      rows.push({
        path: child.path,
        name: entryNameOf(child.path),
        kind: child.kind,
        depth,
        parentPath: parent,
      });
      if (child.kind === 'folder') visit(child.path, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** Copy of `entries` with every ancestor folder of `parentPath` present. */
function withParentChain(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null
): CodeSketchEntry[] {
  const next: CodeSketchEntry[] = [...entries];
  if (!parentPath) return next;
  const parts = parentPath.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const ancestor = parts.slice(0, i).join('/');
    if (!next.some((e) => e.path === ancestor)) next.push({ kind: 'folder', path: ancestor });
  }
  return next;
}

/**
 * Parse a create name into path segments. A slash-separated path such as
 * `src/domain/x.ts` creates every parent folder. Empty segments (leading,
 * trailing, or doubled slashes) and invalid segments are rejected.
 */
// fallow-ignore-next-line complexity
export function parseCreatePathSegments(
  name: string
): { ok: true; segments: string[] } | { ok: false; error: CodeSketchTreeError } {
  if (name.trim().length === 0) return { ok: false, error: 'empty_name' };
  const segments: string[] = [];
  for (const raw of name.split('/')) {
    if (raw.trim().length === 0) return { ok: false, error: 'invalid_name' };
    const err = validateSegmentName(raw);
    if (err) return { ok: false, error: err };
    segments.push(raw.trim());
  }
  return { ok: true, segments };
}

/**
 * Push every intermediate folder in `segments` into `next`. Reuse an
 * existing folder and reject a file that blocks the path.
 * Return the error, or the deepest intermediate path.
 */
// fallow-ignore-next-line complexity
function ensureIntermediateFolders(
  next: CodeSketchEntry[],
  parentPath: string | null,
  segments: readonly string[]
): { ok: true; deepestPath: string | null } | { ok: false; error: CodeSketchTreeError } {
  let currentPath = parentPath;
  for (const segment of segments.slice(0, -1)) {
    currentPath = joinEntryPath(currentPath, segment);
    const existing = next.find((e) => e.path === currentPath);
    if (existing?.kind !== 'folder') {
      if (existing) return { ok: false, error: 'duplicate_name' };
      next.push({ kind: 'folder', path: currentPath });
    }
  }
  return { ok: true, deepestPath: currentPath };
}

// fallow-ignore-next-line complexity
export function addEntry(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null,
  kind: 'file' | 'folder',
  name: string
): CodeSketchTreeResult {
  const parsed = parseCreatePathSegments(name);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { segments } = parsed;
  const next = withParentChain(entries, parentPath);
  const ensured = ensureIntermediateFolders(next, parentPath, segments);
  if (!ensured.ok) return { ok: false, error: ensured.error };
  const leaf = segments[segments.length - 1] ?? '';
  const path = joinEntryPath(ensured.deepestPath, leaf);
  if (hasDuplicateSibling(entries, parentPathOf(path), leaf) || next.some((e) => e.path === path))
    return { ok: false, error: 'duplicate_name' };
  next.push(kind === 'file' ? { kind: 'file', path, content: '' } : { kind: 'folder', path });
  return { ok: true, entries: next };
}

/** Rewrite one entry's path after its ancestor (or itself) is renamed. */
function rewriteRenamedEntry(
  entry: CodeSketchEntry,
  oldPath: string,
  newPath: string
): CodeSketchEntry {
  if (!isPathInside(entry.path, oldPath)) return entry;
  const rewritten = newPath + entry.path.slice(oldPath.length);
  return entry.kind === 'file'
    ? { kind: 'file', path: rewritten, content: entry.content }
    : { kind: 'folder', path: rewritten };
}

export function renameEntry(
  entries: readonly CodeSketchEntry[],
  path: string,
  newName: string
): CodeSketchTreeResult {
  const err = validateSegmentName(newName);
  if (err) return { ok: false, error: err };
  const trimmed = newName.trim();
  const parent = parentPathOf(path);
  if (hasDuplicateSibling(entries, parent, trimmed, path))
    return { ok: false, error: 'duplicate_name' };
  const newPath = renamedEntryPath(path, trimmed);
  if (newPath === path) return { ok: true, entries: [...entries] };
  const next = entries.map((e) => rewriteRenamedEntry(e, path, newPath));
  return { ok: true, entries: next };
}

export function deleteEntry(entries: readonly CodeSketchEntry[], path: string): CodeSketchEntry[] {
  return entries.filter((e) => e.path !== path && !e.path.startsWith(path + '/'));
}

function untitledCandidate(kind: 'file' | 'folder', attempt: number): string {
  if (kind === 'file') return attempt === 1 ? 'untitled.ts' : `untitled-${attempt}.ts`;
  return attempt === 1 ? 'Untitled folder' : `Untitled folder ${attempt}`;
}

export function nextUntitledName(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null,
  kind: 'file' | 'folder'
): string {
  for (let i = 1; ; i++) {
    const candidate = untitledCandidate(kind, i);
    if (!hasDuplicateSibling(entries, parentPath, candidate)) return candidate;
  }
}

export function countFilesInside(
  entries: readonly CodeSketchEntry[],
  path: string,
  kind: 'file' | 'folder'
): number {
  if (kind === 'file') return 1;
  return entries.filter((e) => e.kind === 'file' && e.path.startsWith(path + '/')).length;
}
