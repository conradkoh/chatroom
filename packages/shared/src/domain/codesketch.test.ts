import { describe, expect, test } from 'vitest';

import {
  CODESKETCH_DEFAULT_NAME,
  codeSketchCopyName,
  codeSketchEntriesFromFiles,
  codeSketchFiles,
  validateCodeSketchEntries,
  validateCodeSketchName,
} from './codesketch';

test('default name is the lowercase single-word term', () => {
  expect(CODESKETCH_DEFAULT_NAME).toBe('Untitled codesketch');
});

describe('validateCodeSketchName', () => {
  test('empty', () => {
    expect(validateCodeSketchName('  ')).toEqual({ ok: false, reason: 'empty_name' });
  });
  test('too long', () => {
    expect(validateCodeSketchName('a'.repeat(65))).toEqual({ ok: false, reason: 'name_too_long' });
  });
  test('invalid slash', () => {
    expect(validateCodeSketchName('a/b')).toEqual({ ok: false, reason: 'invalid_name' });
  });
  test('null byte via invalid', () => {
    const r = validateCodeSketchName('a\u0000b');
    expect(r.ok).toBe(false);
  });
  test('valid', () => {
    expect(validateCodeSketchName('Auth redesign')).toEqual({ ok: true });
  });
});

describe('validateCodeSketchEntries', () => {
  test('valid nested tree', () => {
    expect(
      validateCodeSketchEntries([
        { kind: 'folder', path: 'src' },
        { kind: 'folder', path: 'src/auth' },
        { kind: 'file', path: 'src/auth/login.ts', content: 'x' },
        { kind: 'file', path: 'main.go', content: 'package main' },
        { kind: 'file', path: 'app.py', content: 'pass' },
      ])
    ).toEqual({ ok: true });
  });
  test('zero files valid', () => {
    expect(validateCodeSketchEntries([])).toEqual({ ok: true });
  });
  test('too many entries', () => {
    const entries = Array.from({ length: 101 }, (_, i) => ({
      kind: 'file' as const,
      path: `f${i}.ts`,
      content: '',
    }));
    expect(validateCodeSketchEntries(entries)).toEqual({ ok: false, reason: 'too_many_entries' });
  });
  test('invalid path dotdot', () => {
    expect(validateCodeSketchEntries([{ kind: 'file', path: '../x.ts', content: '' }])).toEqual({
      ok: false,
      reason: 'invalid_path',
    });
  });
  test('invalid path backslash', () => {
    expect(validateCodeSketchEntries([{ kind: 'file', path: 'a\\b.ts', content: '' }])).toEqual({
      ok: false,
      reason: 'invalid_path',
    });
  });
  test('invalid path leading slash', () => {
    expect(validateCodeSketchEntries([{ kind: 'file', path: '/a.ts', content: '' }])).toEqual({
      ok: false,
      reason: 'invalid_path',
    });
  });
  test('path too long', () => {
    expect(
      validateCodeSketchEntries([{ kind: 'file', path: 'a'.repeat(201), content: '' }])
    ).toEqual({ ok: false, reason: 'path_too_long' });
  });
  test('duplicate', () => {
    expect(
      validateCodeSketchEntries([
        { kind: 'file', path: 'a.ts', content: '' },
        { kind: 'file', path: 'a.ts', content: 'x' },
      ])
    ).toEqual({ ok: false, reason: 'duplicate_path' });
  });
  test('file parent', () => {
    expect(
      validateCodeSketchEntries([
        { kind: 'file', path: 'a.ts', content: '' },
        { kind: 'file', path: 'a.ts/b.ts', content: '' },
      ])
    ).toEqual({ ok: false, reason: 'file_parent' });
  });
  test('null byte', () => {
    expect(
      validateCodeSketchEntries([{ kind: 'file', path: 'a.ts', content: 'x\u0000y' }])
    ).toEqual({ ok: false, reason: 'null_byte' });
  });
  test('too large', () => {
    expect(
      validateCodeSketchEntries([{ kind: 'file', path: 'a.ts', content: 'x'.repeat(131_073) }])
    ).toEqual({ ok: false, reason: 'too_large' });
  });
});

test('codeSketchEntriesFromFiles adds parents', () => {
  const entries = codeSketchEntriesFromFiles([
    { path: 'src/auth/login.ts', content: 'a' },
    { path: 'src/auth/session.ts', content: 'b' },
  ]);
  expect(entries).toContainEqual({ kind: 'folder', path: 'src' });
  expect(entries).toContainEqual({ kind: 'folder', path: 'src/auth' });
  expect(codeSketchFiles(entries)).toHaveLength(2);
  expect(validateCodeSketchEntries(entries)).toEqual({ ok: true });
});

test('copy name capped', () => {
  expect(codeSketchCopyName('Auth')).toBe('Auth (copy)');
  const long = codeSketchCopyName('a'.repeat(64));
  expect(long.length).toBe(64);
  expect(long.endsWith(' (copy)')).toBe(true);
});
