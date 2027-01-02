import { describe, expect, test } from 'vitest';

import {
  applyPairBackspace,
  applyTypedPair,
  deleteSelectedLines,
  dedentSelectedLines,
  duplicateSelectedLines,
  indentSelectedLines,
  insertLineAbove,
  insertLineBelow,
  moveSelectedLines,
  smartHomeCaret,
  toggleLineComments,
} from './codesketchEditing';

describe('indentSelectedLines and dedentSelectedLines', () => {
  test('Tab indents the cursor line and moves the caret with it', () => {
    const r = indentSelectedLines('const a = 1;\nconst b = 2;', { start: 18, end: 18 });
    expect(r).toEqual({
      value: 'const a = 1;\n  const b = 2;',
      selection: { start: 20, end: 20 },
    });
  });

  test('Tab indents every line intersected by a selection', () => {
    const r = indentSelectedLines('a\nb\nc', { start: 0, end: 3 });
    expect(r).toEqual({ value: '  a\n  b\nc', selection: { start: 2, end: 7 } });
  });

  test('A selection ending at column 0 excludes that line', () => {
    const r = indentSelectedLines('a\nb\nc', { start: 0, end: 4 });
    expect(r).toEqual({ value: '  a\n  b\nc', selection: { start: 2, end: 8 } });
  });

  test('A tab-indented line gains a tab', () => {
    const r = indentSelectedLines('\tconst a = 1;', { start: 1, end: 1 });
    expect(r).toEqual({ value: '\t\tconst a = 1;', selection: { start: 2, end: 2 } });
  });

  test('Shift+Tab removes one unit from each intersected line', () => {
    const r = dedentSelectedLines('  a\n  b\nc', { start: 0, end: 5 });
    expect(r).toEqual({ value: 'a\nb\nc', selection: { start: 0, end: 2 } });
  });

  test('Shift+Tab removes a single space or a tab', () => {
    expect(dedentSelectedLines(' a', { start: 2, end: 2 })?.value).toBe('a');
    expect(dedentSelectedLines('\ta', { start: 2, end: 2 })?.value).toBe('a');
  });

  test('Shift+Tab on an unindented line does not apply', () => {
    expect(dedentSelectedLines('a', { start: 0, end: 0 })).toBeNull();
  });
});

describe('duplicateSelectedLines', () => {
  test('duplicates the cursor line below and keeps the caret in place', () => {
    const r = duplicateSelectedLines('a\nb\nc', { start: 1, end: 1 });
    expect(r).toEqual({ value: 'a\na\nb\nc', selection: { start: 1, end: 1 } });
  });

  test('duplicates the selected lines as a block', () => {
    const r = duplicateSelectedLines('a\nb\nc', { start: 0, end: 3 });
    expect(r).toEqual({ value: 'a\nb\na\nb\nc', selection: { start: 0, end: 3 } });
  });

  test('duplicates the last line', () => {
    const r = duplicateSelectedLines('a\nb', { start: 3, end: 3 });
    expect(r).toEqual({ value: 'a\nb\nb', selection: { start: 3, end: 3 } });
  });
});

describe('moveSelectedLines', () => {
  test('moves the cursor line up and down', () => {
    expect(moveSelectedLines('a\nb\nc', { start: 2, end: 2 }, -1)).toEqual({
      value: 'b\na\nc',
      selection: { start: 0, end: 0 },
    });
    expect(moveSelectedLines('a\nb\nc', { start: 2, end: 2 }, 1)).toEqual({
      value: 'a\nc\nb',
      selection: { start: 4, end: 4 },
    });
  });

  test('moves a selected block down over the next line', () => {
    const r = moveSelectedLines('a\nb\nc\nd', { start: 2, end: 5 }, 1);
    expect(r).toEqual({ value: 'a\nd\nb\nc', selection: { start: 4, end: 7 } });
  });

  test('does not move past the first or last line', () => {
    expect(moveSelectedLines('a\nb', { start: 0, end: 0 }, -1)).toBeNull();
    expect(moveSelectedLines('a\nb', { start: 2, end: 2 }, 1)).toBeNull();
  });
});

describe('deleteSelectedLines', () => {
  test('deletes the cursor line', () => {
    expect(deleteSelectedLines('a\nb\nc', { start: 2, end: 2 })).toEqual({
      value: 'a\nc',
      selection: { start: 2, end: 2 },
    });
  });

  test('deletes the first line and lands at column 0', () => {
    expect(deleteSelectedLines('a\nb\nc', { start: 0, end: 0 })).toEqual({
      value: 'b\nc',
      selection: { start: 0, end: 0 },
    });
  });

  test('deleting the last line lands at the end of the previous line', () => {
    expect(deleteSelectedLines('a\nb\nc', { start: 4, end: 4 })).toEqual({
      value: 'a\nb',
      selection: { start: 3, end: 3 },
    });
  });

  test('deleting a selection removes its whole lines', () => {
    expect(deleteSelectedLines('a\nb\nc', { start: 0, end: 4 })).toEqual({
      value: 'c',
      selection: { start: 0, end: 0 },
    });
  });

  test('deleting every line leaves an empty document', () => {
    expect(deleteSelectedLines('a\nb', { start: 0, end: 3 })).toEqual({
      value: '',
      selection: { start: 0, end: 0 },
    });
  });
});

describe('insertLineBelow and insertLineAbove', () => {
  test('Ctrl+Enter adds a line below without splitting the current line', () => {
    const r = insertLineBelow('const a = 1;', { start: 5, end: 5 });
    expect(r).toEqual({ value: 'const a = 1;\n', selection: { start: 13, end: 13 } });
  });

  test('Ctrl+Enter carries the current indentation', () => {
    const r = insertLineBelow('  const a = 1;\n  const b = 2;', { start: 3, end: 3 });
    expect(r).toEqual({
      value: '  const a = 1;\n  \n  const b = 2;',
      selection: { start: 17, end: 17 },
    });
  });

  test('Ctrl+Shift+Enter adds an indented line above', () => {
    const r = insertLineAbove('  const a = 1;\n  const b = 2;', { start: 17, end: 17 });
    expect(r).toEqual({
      value: '  const a = 1;\n  \n  const b = 2;',
      selection: { start: 17, end: 17 },
    });
  });

  test('Ctrl+Shift+Enter above the first line inserts at document start', () => {
    const r = insertLineAbove('a\nb', { start: 0, end: 0 });
    expect(r).toEqual({ value: '\na\nb', selection: { start: 0, end: 0 } });
  });
});

describe('toggleLineComments', () => {
  test('comments a TypeScript line with // and restores it on a second toggle', () => {
    const once = toggleLineComments('const a = 1;', { start: 5, end: 5 }, 'main.ts');
    expect(once).toEqual({
      value: '// const a = 1;',
      selection: { start: 8, end: 8 },
    });
    expect(
      toggleLineComments(once?.value ?? '', once?.selection ?? { start: 0, end: 0 }, 'main.ts')
    ).toEqual({
      value: 'const a = 1;',
      selection: { start: 5, end: 5 },
    });
  });

  test('comments after the indentation', () => {
    expect(toggleLineComments('  const a = 1;', { start: 3, end: 3 }, 'main.ts')?.value).toBe(
      '  // const a = 1;'
    );
    expect(toggleLineComments('  // const a = 1;', { start: 5, end: 5 }, 'main.ts')?.value).toBe(
      '  const a = 1;'
    );
  });

  test('uncomments a marker written without a following space', () => {
    expect(toggleLineComments('//const a = 1;', { start: 2, end: 2 }, 'main.ts')?.value).toBe(
      'const a = 1;'
    );
  });

  test('uses // for Go and # for Python', () => {
    expect(toggleLineComments('x := 1', { start: 0, end: 0 }, 'main.go')?.value).toBe('// x := 1');
    expect(toggleLineComments('x = 1', { start: 0, end: 0 }, 'main.py')?.value).toBe('# x = 1');
    expect(toggleLineComments('# x = 1', { start: 2, end: 2 }, 'main.py')?.value).toBe('x = 1');
  });

  test('comments every selected line when any line is uncommented', () => {
    const r = toggleLineComments('// a\nb', { start: 0, end: 6 }, 'main.ts');
    expect(r?.value).toBe('// // a\n// b');
  });

  test('skips blank lines and does not apply when only blanks are selected', () => {
    expect(toggleLineComments('a\n\nb', { start: 0, end: 4 }, 'main.ts')?.value).toBe(
      '// a\n\n// b'
    );
    expect(toggleLineComments('\n', { start: 0, end: 0 }, 'main.ts')).toBeNull();
  });
});

describe('smartHomeCaret', () => {
  test('first press lands on the first non-whitespace character', () => {
    expect(smartHomeCaret('  const a = 1;', 8)).toBe(2);
    expect(smartHomeCaret('  const a = 1;', 0)).toBe(2);
    expect(smartHomeCaret('a\n  b', 5)).toBe(4);
  });

  test('second press on that spot lands at column 0', () => {
    expect(smartHomeCaret('  const a = 1;', 2)).toBe(0);
    expect(smartHomeCaret('a\n  b', 4)).toBe(2);
  });

  test('an unindented line stays at column 0', () => {
    expect(smartHomeCaret('const a = 1;', 3)).toBe(0);
    expect(smartHomeCaret('const a = 1;', 0)).toBe(0);
  });

  test('an all-whitespace line toggles between its end and column 0', () => {
    expect(smartHomeCaret('    ', 2)).toBe(4);
    expect(smartHomeCaret('    ', 4)).toBe(0);
  });
});

describe('applyTypedPair', () => {
  test('typing an opener inserts the pair with the caret between', () => {
    expect(applyTypedPair('const a = ', { start: 10, end: 10 }, '{')).toEqual({
      value: 'const a = {}',
      selection: { start: 11, end: 11 },
    });
    expect(applyTypedPair('call', { start: 4, end: 4 }, '(')).toEqual({
      value: 'call()',
      selection: { start: 5, end: 5 },
    });
    expect(applyTypedPair('', { start: 0, end: 0 }, '"')).toEqual({
      value: '""',
      selection: { start: 1, end: 1 },
    });
  });

  test('a quote after a word character inserts a single quote', () => {
    expect(applyTypedPair('don', { start: 3, end: 3 }, "'")).toBeNull();
    expect(applyTypedPair('abc123', { start: 6, end: 6 }, '"')).toBeNull();
    expect(applyTypedPair('a_b', { start: 3, end: 3 }, "'")).toBeNull();
  });

  test('a quote at the start or after whitespace, an opener, or = inserts the pair', () => {
    expect(applyTypedPair('', { start: 0, end: 0 }, "'")).toEqual({
      value: "''",
      selection: { start: 1, end: 1 },
    });
    expect(applyTypedPair('x = ', { start: 4, end: 4 }, '"')).toEqual({
      value: 'x = ""',
      selection: { start: 5, end: 5 },
    });
    expect(applyTypedPair('a =', { start: 3, end: 3 }, '"')).toEqual({
      value: 'a =""',
      selection: { start: 4, end: 4 },
    });
    expect(applyTypedPair('(', { start: 1, end: 1 }, '"')).toEqual({
      value: '(""',
      selection: { start: 2, end: 2 },
    });
  });

  test('typing a matching closer over the auto-closed one steps over it', () => {
    expect(applyTypedPair('{}', { start: 1, end: 1 }, '}')).toEqual({
      value: '{}',
      selection: { start: 2, end: 2 },
    });
    expect(applyTypedPair('""', { start: 1, end: 1 }, '"')).toEqual({
      value: '""',
      selection: { start: 2, end: 2 },
    });
    // Step-over still wins when the matching quote is immediately ahead,
    // even when the character before the caret is a word character.
    expect(applyTypedPair("don'", { start: 3, end: 3 }, "'")).toEqual({
      value: "don'",
      selection: { start: 4, end: 4 },
    });
  });

  test('typing an opener around a selection wraps the selection', () => {
    expect(applyTypedPair('x abc y', { start: 2, end: 5 }, '(')).toEqual({
      value: 'x (abc) y',
      selection: { start: 3, end: 6 },
    });
    expect(applyTypedPair('abc', { start: 0, end: 3 }, "'")).toEqual({
      value: "'abc'",
      selection: { start: 1, end: 4 },
    });
    // A quote around a selection still wraps, even after a word character.
    expect(applyTypedPair('xabc', { start: 1, end: 4 }, "'")).toEqual({
      value: "x'abc'",
      selection: { start: 2, end: 5 },
    });
  });

  test('ordinary characters and unmatched closers keep default behaviour', () => {
    expect(applyTypedPair('a', { start: 1, end: 1 }, 'b')).toBeNull();
    expect(applyTypedPair('{', { start: 1, end: 1 }, '}')).toBeNull();
  });
});

describe('applyPairBackspace', () => {
  test('Backspace inside an empty pair removes both characters', () => {
    expect(applyPairBackspace('{}', { start: 1, end: 1 })).toEqual({
      value: '',
      selection: { start: 0, end: 0 },
    });
    expect(applyPairBackspace('f({})', { start: 3, end: 3 })).toEqual({
      value: 'f()',
      selection: { start: 2, end: 2 },
    });
  });

  test('Backspace elsewhere keeps default behaviour', () => {
    expect(applyPairBackspace('ab', { start: 1, end: 1 })).toBeNull();
    expect(applyPairBackspace('{}', { start: 0, end: 2 })).toBeNull();
    expect(applyPairBackspace('{}', { start: 2, end: 2 })).toBeNull();
  });
});
