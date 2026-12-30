import { isValidAttachmentFilename } from './file-attachment';

export const CODESKETCH_MAX_NAME_LENGTH = 64;
export const CODESKETCH_MAX_PATH_LENGTH = 200;
export const CODESKETCH_MAX_ENTRIES = 100;
export const CODESKETCH_MAX_CONTENT_CHARS = 131_072;
export const CODESKETCH_MAX_MESSAGE_CHARS = 262_144;
export const CODESKETCH_MAX_PER_MESSAGE = 10;
export const CODESKETCH_MAX_DRAFTS_PER_OWNER = 50;
export const CODESKETCH_DEFAULT_NAME = 'Untitled Codesketch';

export interface CodeSketchFile {
  path: string;
  content: string;
}
export type CodeSketchEntry =
  | { kind: 'file'; path: string; content: string }
  | { kind: 'folder'; path: string };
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

export function validateCodeSketchName(name: string): CodeSketchValidation {
  const trimmed = name.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'empty_name' };
  if (trimmed.length > CODESKETCH_MAX_NAME_LENGTH) return { ok: false, reason: 'name_too_long' };
  if (trimmed.includes('\u0000')) return { ok: false, reason: 'null_byte' };
  if (!isValidAttachmentFilename(trimmed)) return { ok: false, reason: 'invalid_name' };
  return { ok: true };
}

export function validateCodeSketchEntries(
  entries: readonly CodeSketchEntry[]
): CodeSketchValidation {
  if (entries.length > CODESKETCH_MAX_ENTRIES) return { ok: false, reason: 'too_many_entries' };
  const seen = new Set<string>();
  let totalChars = 0;
  for (const entry of entries) {
    const path = entry.path;
    if (path.length === 0) return { ok: false, reason: 'invalid_path' };
    if (path.length > CODESKETCH_MAX_PATH_LENGTH) return { ok: false, reason: 'path_too_long' };
    if (path.startsWith('/') || path.endsWith('/')) return { ok: false, reason: 'invalid_path' };
    const segments = path.split('/');
    for (const seg of segments) {
      if (seg.length === 0) return { ok: false, reason: 'invalid_path' };
      if (seg.length > CODESKETCH_MAX_NAME_LENGTH) return { ok: false, reason: 'path_too_long' };
      if (!isValidAttachmentFilename(seg)) return { ok: false, reason: 'invalid_path' };
    }
    if (entry.kind === 'file') {
      if (entry.content.includes('\u0000')) return { ok: false, reason: 'null_byte' };
      totalChars += entry.content.length;
    }
    if (seen.has(path)) return { ok: false, reason: 'duplicate_path' };
    seen.add(path);
  }
  if (totalChars > CODESKETCH_MAX_CONTENT_CHARS) return { ok: false, reason: 'too_large' };
  const filePaths = entries.filter((e) => e.kind === 'file').map((e) => e.path);
  for (const entry of entries) {
    for (const fp of filePaths) {
      if (entry.path === fp) continue;
      if (entry.path.startsWith(fp + '/')) return { ok: false, reason: 'file_parent' };
    }
  }
  return { ok: true };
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
