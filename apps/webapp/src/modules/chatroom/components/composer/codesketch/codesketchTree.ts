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
  | { ok: true; entries: CodeSketchEntry[] }
  | { ok: false; error: CodeSketchTreeError };

function parentOf(path: string): string | null {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? null : path.slice(0, idx);
}
function nameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}
function validateSegmentName(name: string): CodeSketchTreeError | null {
  if (name.trim().length === 0) return 'empty_name';
  const trimmed = name.trim();
  if (trimmed.length > 64 || !isValidAttachmentFilename(trimmed)) return 'invalid_name';
  return null;
}
function hasDuplicateSibling(entries: readonly CodeSketchEntry[], parentPath: string | null, name: string, excludePath?: string): boolean {
  return entries.some((e) => e.path !== excludePath && parentOf(e.path) === parentPath && nameOf(e.path) === name);
}

export function buildTreeRows(entries: readonly CodeSketchEntry[]): CodeSketchTreeRow[] {
  const rows: CodeSketchTreeRow[] = [];
  const childrenByParent = new Map<string | null, CodeSketchEntry[]>();
  for (const e of entries) {
    const parent = parentOf(e.path);
    const list = childrenByParent.get(parent) ?? [];
    list.push(e);
    childrenByParent.set(parent, list);
  }
  // Also include implicit folders that may not have explicit entries
  const seen = new Set(entries.map((e) => e.path));
  for (const e of entries) {
    let parent = parentOf(e.path);
    while (parent) {
      if (!seen.has(parent)) {
        seen.add(parent);
        const list = childrenByParent.get(parentOf(parent)) ?? [];
        if (!list.some((c) => c.path === parent)) list.push({ kind: 'folder', path: parent });
        childrenByParent.set(parentOf(parent), list);
      }
      parent = parentOf(parent);
    }
  }
  const visit = (parent: string | null, depth: number) => {
    const children = (childrenByParent.get(parent) ?? []).slice().sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return nameOf(a.path).localeCompare(nameOf(b.path));
    });
    for (const child of children) {
      rows.push({ path: child.path, name: nameOf(child.path), kind: child.kind, depth, parentPath: parent });
      if (child.kind === 'folder') visit(child.path, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

export function addEntry(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null,
  kind: 'file' | 'folder',
  name: string
): CodeSketchTreeResult {
  const err = validateSegmentName(name);
  if (err) return { ok: false, error: err };
  const trimmed = name.trim();
  if (hasDuplicateSibling(entries, parentPath, trimmed)) return { ok: false, error: 'duplicate_name' };
  const path = parentPath ? `${parentPath}/${trimmed}` : trimmed;
  const next: CodeSketchEntry[] = [...entries];
  // Ensure parent folder chain exists as entries
  if (parentPath) {
    const parts = parentPath.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      if (!next.some((e) => e.path === p)) next.push({ kind: 'folder', path: p });
    }
  }
  next.push(kind === 'file' ? { kind: 'file', path, content: '' } : { kind: 'folder', path });
  return { ok: true, entries: next };
}

export function renameEntry(
  entries: readonly CodeSketchEntry[],
  path: string,
  newName: string
): CodeSketchTreeResult {
  const err = validateSegmentName(newName);
  if (err) return { ok: false, error: err };
  const trimmed = newName.trim();
  const parent = parentOf(path);
  if (hasDuplicateSibling(entries, parent, trimmed, path)) return { ok: false, error: 'duplicate_name' };
  const newPath = parent ? `${parent}/${trimmed}` : trimmed;
  if (newPath === path) return { ok: true, entries: [...entries] };
  const next = entries.map((e) => {
    if (e.path === path) {
      return e.kind === 'file'
        ? { kind: 'file' as const, path: newPath, content: e.content }
        : { kind: 'folder' as const, path: newPath };
    }
    if (e.path.startsWith(path + '/')) {
      const rest = e.path.slice(path.length);
      const rewritten = newPath + rest;
      return e.kind === 'file'
        ? { kind: 'file' as const, path: rewritten, content: e.content }
        : { kind: 'folder' as const, path: rewritten };
    }
    return e;
  });
  return { ok: true, entries: next };
}

export function deleteEntry(entries: readonly CodeSketchEntry[], path: string): CodeSketchEntry[] {
  return entries.filter((e) => e.path !== path && !e.path.startsWith(path + '/'));
}

export function nextUntitledName(
  entries: readonly CodeSketchEntry[],
  parentPath: string | null,
  kind: 'file' | 'folder'
): string {
  const base = kind === 'file' ? 'untitled.ts' : 'Untitled folder';
  if (!hasDuplicateSibling(entries, parentPath, base)) return base;
  for (let i = 2; ; i++) {
    const candidate = kind === 'file' ? `untitled-${i}.ts` : `Untitled folder ${i}`;
    if (!hasDuplicateSibling(entries, parentPath, candidate)) return candidate;
  }
}

export function countFilesInside(entries: readonly CodeSketchEntry[], path: string, kind: 'file' | 'folder'): number {
  if (kind === 'file') return 1;
  return entries.filter((e) => e.kind === 'file' && e.path.startsWith(path + '/')).length;
}
