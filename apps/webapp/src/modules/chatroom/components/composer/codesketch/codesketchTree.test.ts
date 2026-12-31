import { validateCodeSketchEntries } from '@workspace/shared/domain/codesketch';
import { describe, expect, test } from 'vitest';

import {
  addEntry,
  buildTreeRows,
  deleteEntry,
  isPathInside,
  joinEntryPath,
  parentPathOf,
  remapSelectionAfterRename,
  renamedEntryPath,
  renameEntry,
} from './codesketchTree';

describe('codesketchTree', () => {
  test('create nested file', () => {
    const r1 = addEntry([], null, 'folder', 'src');
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const r2 = addEntry(r1.entries, 'src', 'file', 'a.ts');
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.entries).toContainEqual({ kind: 'file', path: 'src/a.ts', content: '' });
    expect(validateCodeSketchEntries(r2.entries)).toEqual({ ok: true });
    expect(buildTreeRows(r2.entries).map((r) => r.path)).toEqual(['src', 'src/a.ts']);
  });

  test('rename file and folder descendants follow', () => {
    let entries = addEntry([], null, 'folder', 'a');
    if (!entries.ok) throw new Error('add');
    const f = addEntry(entries.entries, 'a', 'file', 'b.ts');
    if (!f.ok) throw new Error('add file');
    entries = f;
    const renamedFile = renameEntry(entries.entries, 'a/b.ts', 'c.ts');
    expect(renamedFile.ok).toBe(true);
    if (!renamedFile.ok) return;
    expect(renamedFile.entries.some((e) => e.path === 'a/c.ts')).toBe(true);
    const renamedFolder = renameEntry(renamedFile.entries, 'a', 'src');
    expect(renamedFolder.ok).toBe(true);
    if (!renamedFolder.ok) return;
    expect(renamedFolder.entries.some((e) => e.path === 'src/c.ts')).toBe(true);
    expect(validateCodeSketchEntries(renamedFolder.entries)).toEqual({ ok: true });
  });

  test('delete folder removes descendants', () => {
    const entries = [
      { kind: 'folder' as const, path: 'src' },
      { kind: 'file' as const, path: 'src/a.ts', content: 'x' },
      { kind: 'file' as const, path: 'other.ts', content: 'y' },
    ];
    const next = deleteEntry(entries, 'src');
    expect(next.map((e) => e.path)).toEqual(['other.ts']);
  });

  test('duplicate sibling rejected', () => {
    const entries = [{ kind: 'file' as const, path: 'a.ts', content: '' }];
    expect(addEntry(entries, null, 'file', 'a.ts')).toEqual({ ok: false, error: 'duplicate_name' });
    expect(renameEntry(entries, 'a.ts', '')).toEqual({ ok: false, error: 'empty_name' });
  });

  test('empty name rejected', () => {
    expect(addEntry([], null, 'file', '')).toEqual({ ok: false, error: 'empty_name' });
    expect(addEntry([], null, 'file', '  ')).toEqual({ ok: false, error: 'empty_name' });
  });

  test('invalid name rejected', () => {
    expect(addEntry([], null, 'file', 'a\\b')).toEqual({ ok: false, error: 'invalid_name' });
    expect(addEntry([], null, 'file', '/a.ts')).toEqual({ ok: false, error: 'invalid_name' });
    expect(addEntry([], null, 'file', 'a.ts/')).toEqual({ ok: false, error: 'invalid_name' });
    expect(addEntry([], null, 'file', 'src//a.ts')).toEqual({ ok: false, error: 'invalid_name' });
    expect(addEntry([], null, 'file', 'src/')).toEqual({ ok: false, error: 'invalid_name' });
  });

  test('create nested folder path creates every parent', () => {
    const r = addEntry([], null, 'folder', 'src/domain');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toContainEqual({ kind: 'folder', path: 'src' });
    expect(r.entries).toContainEqual({ kind: 'folder', path: 'src/domain' });
    expect(validateCodeSketchEntries(r.entries)).toEqual({ ok: true });
    expect(buildTreeRows(r.entries).map((row) => row.path)).toEqual(['src', 'src/domain']);
  });

  test('create nested file path creates its parents', () => {
    const r = addEntry([], null, 'file', 'src/domain/x.ts');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toContainEqual({ kind: 'folder', path: 'src' });
    expect(r.entries).toContainEqual({ kind: 'folder', path: 'src/domain' });
    expect(r.entries).toContainEqual({ kind: 'file', path: 'src/domain/x.ts', content: '' });
    expect(validateCodeSketchEntries(r.entries)).toEqual({ ok: true });
  });

  test('create nested path reuses an existing folder and trims segments', () => {
    const first = addEntry([], null, 'folder', 'src');
    if (!first.ok) throw new Error('add src');
    const r = addEntry(first.entries, null, 'file', ' src / domain / x.ts ');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.filter((e) => e.path === 'src')).toHaveLength(1);
    expect(r.entries).toContainEqual({ kind: 'file', path: 'src/domain/x.ts', content: '' });
    expect(validateCodeSketchEntries(r.entries)).toEqual({ ok: true });
  });

  test('create nested path rejects duplicate leaf and a file blocking a folder', () => {
    const entries = [
      { kind: 'folder' as const, path: 'src' },
      { kind: 'file' as const, path: 'src/x.ts', content: '' },
      { kind: 'file' as const, path: 'blocker', content: '' },
    ];
    expect(addEntry(entries, null, 'file', 'src/x.ts')).toEqual({
      ok: false,
      error: 'duplicate_name',
    });
    expect(addEntry(entries, null, 'file', 'blocker/y.ts')).toEqual({
      ok: false,
      error: 'duplicate_name',
    });
    expect(addEntry(entries, null, 'folder', 'src/domain/deep/bad\\name')).toEqual({
      ok: false,
      error: 'invalid_name',
    });
  });

  test('rename stays a single name', () => {
    const entries = [{ kind: 'file' as const, path: 'a.ts', content: '' }];
    expect(renameEntry(entries, 'a.ts', 'src/b.ts')).toEqual({
      ok: false,
      error: 'invalid_name',
    });
  });

  test('path helpers split and join segments', () => {
    expect(parentPathOf('src/auth/login.ts')).toBe('src/auth');
    expect(parentPathOf('login.ts')).toBeNull();
    expect(joinEntryPath(null, 'a.ts')).toBe('a.ts');
    expect(joinEntryPath('src', 'a.ts')).toBe('src/a.ts');
    expect(renamedEntryPath('src/auth.ts', ' main.ts ')).toBe('src/main.ts');
    expect(renamedEntryPath('auth.ts', 'main.ts')).toBe('main.ts');
  });

  test('isPathInside matches self and descendants only', () => {
    expect(isPathInside('src/a.ts', 'src')).toBe(true);
    expect(isPathInside('src', 'src')).toBe(true);
    expect(isPathInside('src2/a.ts', 'src')).toBe(false);
    expect(isPathInside('other.ts', 'src')).toBe(false);
  });

  test('selection follows a renamed entry and its descendants', () => {
    expect(remapSelectionAfterRename('src/auth.ts', 'src', 'app')).toBe('app/auth.ts');
    expect(remapSelectionAfterRename('src', 'src', 'app')).toBe('app');
    expect(remapSelectionAfterRename('other.ts', 'src', 'app')).toBe('other.ts');
    expect(remapSelectionAfterRename(null, 'src', 'app')).toBeNull();
    expect(remapSelectionAfterRename('src2/a.ts', 'src', 'app')).toBe('src2/a.ts');
  });
});
