import { describe, expect, test } from 'vitest';

import { applyEnterIndentation } from './codesketchIndent';

describe('applyEnterIndentation', () => {
  test('TS: Enter after an open brace indents one level', () => {
    const value = 'function f() {';
    const r = applyEnterIndentation(value, value.length, 'main.ts');
    expect(r).toEqual({ value: 'function f() {\n  ', caret: value.length + 3 });
  });

  test('TS: Enter on a plain line carries the current indentation', () => {
    const value = '  const x = 1;';
    const r = applyEnterIndentation(value, value.length, 'main.ts');
    expect(r?.value).toBe('  const x = 1;\n  ');
    expect(r?.caret).toBe(value.length + 3);
  });

  test('TS: Enter before a closing brace dedents the new line', () => {
    const value = '  if (x) {\n    return 1;\n  }';
    const caret = value.indexOf('\n  }') + 1;
    const r = applyEnterIndentation(value, caret, 'main.ts');
    expect(r?.value).toBe('  if (x) {\n    return 1;\n\n  }');
    expect(r?.caret).toBe(caret + 1);
  });

  test('TS: Enter between braces splits with an indented middle line', () => {
    const value = 'foo({})';
    const caret = 5;
    const r = applyEnterIndentation(value, caret, 'main.ts');
    expect(r?.value).toBe('foo({\n  \n})');
    expect(r?.caret).toBe(8);
  });

  test('TS: Enter after an open bracket and parenthesis indents', () => {
    expect(applyEnterIndentation('const a = [', 11, 'main.ts')?.value).toBe('const a = [\n  ');
    expect(applyEnterIndentation('call(', 5, 'main.ts')?.value).toBe('call(\n  ');
  });

  test('Go: Enter after an open brace indents one level', () => {
    const value = 'func main() {';
    const r = applyEnterIndentation(value, value.length, 'main.go');
    expect(r?.value).toBe('func main() {\n  ');
  });

  test('Go: a tab-indented line gains a tab level', () => {
    const value = '\tif x {';
    const r = applyEnterIndentation(value, value.length, 'main.go');
    expect(r?.value).toBe('\tif x {\n\t\t');
  });

  test('Python: a line ending in a colon indents', () => {
    const value = 'def f():';
    const r = applyEnterIndentation(value, value.length, 'main.py');
    expect(r?.value).toBe('def f():\n  ');
    expect(applyEnterIndentation('if x:', 5, 'main.py')?.value).toBe('if x:\n  ');
  });

  test('Python: a plain line carries indentation without adding a level', () => {
    const value = '    return 1';
    const r = applyEnterIndentation(value, value.length, 'main.py');
    expect(r?.value).toBe('    return 1\n    ');
  });

  test('Colon does not indent outside Python', () => {
    const value = 'case 1:';
    const r = applyEnterIndentation(value, value.length, 'main.ts');
    expect(r?.value).toBe('case 1:\n');
  });

  test('Range selection keeps default behaviour', () => {
    expect(applyEnterIndentation('a{b}c', 2, 'main.ts', 4)).toBeNull();
  });

  test('Mid-line Enter keeps the trailing text after the caret', () => {
    const value = 'const x = 1;';
    const r = applyEnterIndentation(value, 8, 'main.ts');
    expect(r?.value).toBe('const x \n= 1;');
  });
});
