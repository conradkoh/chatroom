import { describe, expect, test } from 'vitest';

import {
  applyImportSuggestion,
  caretAfterAcceptedImport,
  detectImportContext,
  hasImportSuggestionQuery,
  suggestImportPaths,
} from './codesketchImportPaths';

describe('detectImportContext', () => {
  test('typescript from quotes', () => {
    const value = "import { x } from './se";
    const ctx = detectImportContext(value, value.length);
    expect(ctx?.token).toBe('./se');
  });
  test('typescript side-effect', () => {
    const value = "import './a";
    expect(detectImportContext(value, value.length)?.token).toBe('./a');
  });
  test('go quoted', () => {
    const value = 'import "fmt';
    expect(detectImportContext(value, value.length)?.token).toBe('fmt');
  });
  test('python from', () => {
    const value = 'from src.auth import x';
    const caret = value.indexOf('src') + 3;
    expect(detectImportContext(value, caret)?.token).toBe('src');
  });
  test('python import', () => {
    const value = 'import src.auth';
    const caret = value.indexOf('auth');
    expect(detectImportContext(value, caret)?.token).toBe('src.');
  });
  test('no context outside import', () => {
    const value = 'const x = 1;';
    expect(detectImportContext(value, 5)).toBeNull();
  });
});

describe('suggestImportPaths', () => {
  test('matches codesketch file, prefix first, excludes current, cap 5', () => {
    const files = [
      'src/auth/session.ts',
      'src/auth/token.ts',
      'a.ts',
      'b.ts',
      'c.ts',
      'd.ts',
      'e.ts',
      'f.ts',
    ];
    const out = suggestImportPaths(files, './se', 'a.ts');
    expect(out[0]).toBe('src/auth/session.ts');
    expect(out).not.toContain('a.ts');
    expect(out.length).toBeLessThanOrEqual(5);
  });
  test('apply replaces token', () => {
    const value = "import { x } from './se';";
    const ctx = detectImportContext(value, "import { x } from './se".length);
    expect(ctx).not.toBeNull();
    if (!ctx) return;
    const applied = applyImportSuggestion(value, ctx, 'src/auth/session.ts');
    expect(applied.value).toBe("import { x } from 'src/auth/session.ts';");
    expect(applied.caret).toBe(ctx.start + 'src/auth/session.ts'.length);
  });
});

describe('hasImportSuggestionQuery', () => {
  test('an empty or whitespace token takes no popup', () => {
    expect(hasImportSuggestionQuery('')).toBe(false);
    expect(hasImportSuggestionQuery('   ')).toBe(false);
  });
  test('a dot, a path prefix, and ./ are queries', () => {
    expect(hasImportSuggestionQuery('.')).toBe(true);
    expect(hasImportSuggestionQuery('./se')).toBe(true);
    expect(hasImportSuggestionQuery('./')).toBe(true);
  });
});

describe('caretAfterAcceptedImport', () => {
  test('moves past a closing quote', () => {
    const value = "import { x } from './se';";
    const ctx = detectImportContext(value, 21); // token './'
    expect(ctx).not.toBeNull();
    if (!ctx) return;
    expect(caretAfterAcceptedImport(value, ctx, 'src/service.ts')).toBe(34); // between ' and ;
  });

  test('stays at the path end without a closing quote', () => {
    const value = "import { x } from './se";
    const ctx = detectImportContext(value, value.length);
    expect(ctx).not.toBeNull();
    if (!ctx) return;
    expect(caretAfterAcceptedImport(value, ctx, 'src/service.ts')).toBe(
      19 + 'src/service.ts'.length
    );
  });
});
