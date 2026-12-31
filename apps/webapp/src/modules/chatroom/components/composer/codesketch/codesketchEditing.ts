/**
 * Pure text transformations for Codesketch keyboard editing.
 *
 * Each function takes the document text and a TextSelection and returns
 * the new text plus the new selection, or null when the operation does
 * not apply (the caller then keeps the default browser behaviour). Line
 * operations affect every line the selection intersects. A selection
 * that ends at column 0 of a line does not include that line.
 */

export type TextSelection = { start: number; end: number };
export type TextEdit = { value: string; selection: TextSelection };

const OPEN_TO_CLOSE: Record<string, string> = {
  '{': '}',
  '[': ']',
  '(': ')',
  '"': '"',
  "'": "'",
};
const CLOSERS = new Set(['}', ']', ')']);
const WORD_CHARACTER = /[A-Za-z0-9_]/;

function isPythonPath(path: string): boolean {
  return path.endsWith('.py') || path.endsWith('.pyi');
}

function linesOf(value: string): { lines: string[]; starts: number[] } {
  const lines = value.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return { lines, starts };
}

function lineIndexAt(starts: number[], pos: number): number {
  let index = 0;
  for (let i = 0; i < starts.length; i += 1) {
    if ((starts[i] ?? 0) <= pos) index = i;
  }
  return index;
}

type Affected = { lines: string[]; starts: number[]; first: number; last: number };

function affectedLines(value: string, selection: TextSelection): Affected {
  const { lines, starts } = linesOf(value);
  const first = lineIndexAt(starts, selection.start);
  let last = lineIndexAt(starts, selection.end);
  if (selection.end > selection.start && selection.end === starts[last] && last > first) {
    last -= 1;
  }
  return { lines, starts, first, last };
}

function indentOf(line: string): string {
  return line.match(/^[ \t]*/)?.[0] ?? '';
}

function indentUnit(lines: string[], first: number, last: number): string {
  for (let i = first; i <= last; i += 1) {
    if ((lines[i] ?? '').startsWith('\t')) return '\t';
  }
  return '  ';
}

type PointEdit = { at: number; removed: number; inserted: number };

/** Map an original offset through sorted insertions and removals. */
// fallow-ignore-next-line complexity
function mapPosition(pos: number, edits: PointEdit[]): number {
  let shift = 0;
  for (const edit of edits) {
    if (pos < edit.at) break;
    if (edit.removed === 0) {
      if (pos >= edit.at) shift += edit.inserted;
      continue;
    }
    if (pos <= edit.at) break;
    if (pos < edit.at + edit.removed) return edit.at + shift;
    shift -= edit.removed;
  }
  return pos + shift;
}

function mapSelection(selection: TextSelection, edits: PointEdit[]): TextSelection {
  return {
    start: mapPosition(selection.start, edits),
    end: mapPosition(selection.end, edits),
  };
}

/** Indent every line the selection intersects by one unit. */
export function indentSelectedLines(value: string, selection: TextSelection): TextEdit {
  const { lines, starts, first, last } = affectedLines(value, selection);
  const unit = indentUnit(lines, first, last);
  const edits: PointEdit[] = [];
  for (let i = first; i <= last; i += 1) {
    edits.push({ at: starts[i] ?? 0, removed: 0, inserted: unit.length });
    lines[i] = unit + (lines[i] ?? '');
  }
  return { value: lines.join('\n'), selection: mapSelection(selection, edits) };
}

function dedentAmount(line: string): number {
  if (line.startsWith('\t')) return 1;
  if (line.startsWith('  ')) return 2;
  if (line.startsWith(' ')) return 1;
  return 0;
}

/** Remove one indentation unit from every intersected line. */
// fallow-ignore-next-line complexity
export function dedentSelectedLines(value: string, selection: TextSelection): TextEdit | null {
  const { lines, starts, first, last } = affectedLines(value, selection);
  const edits: PointEdit[] = [];
  for (let i = first; i <= last; i += 1) {
    const amount = dedentAmount(lines[i] ?? '');
    if (amount === 0) continue;
    edits.push({ at: starts[i] ?? 0, removed: amount, inserted: 0 });
    lines[i] = (lines[i] ?? '').slice(amount);
  }
  if (edits.length === 0) return null;
  return { value: lines.join('\n'), selection: mapSelection(selection, edits) };
}

/** Duplicate the intersected lines directly below them. */
export function duplicateSelectedLines(value: string, selection: TextSelection): TextEdit {
  const { lines, starts, first, last } = affectedLines(value, selection);
  const copy = lines.slice(first, last + 1).join('\n');
  const insertAt = (starts[last] ?? 0) + (lines[last] ?? '').length;
  return {
    value: value.slice(0, insertAt) + '\n' + copy + value.slice(insertAt),
    selection: { ...selection },
  };
}

/** Move the intersected lines up or down by one line. */
// fallow-ignore-next-line complexity
export function moveSelectedLines(
  value: string,
  selection: TextSelection,
  direction: -1 | 1
): TextEdit | null {
  const { lines, first, last } = affectedLines(value, selection);
  const block = lines.slice(first, last + 1);
  let shift: number;
  let next: string[];
  if (direction === -1) {
    if (first === 0) return null;
    const above = lines[first - 1] ?? '';
    shift = -(above.length + 1);
    next = [...lines.slice(0, first - 1), ...block, above, ...lines.slice(last + 1)];
  } else {
    if (last === lines.length - 1) return null;
    const below = lines[last + 1] ?? '';
    shift = below.length + 1;
    next = [...lines.slice(0, first), below, ...block, ...lines.slice(last + 2)];
  }
  return {
    value: next.join('\n'),
    selection: { start: selection.start + shift, end: selection.end + shift },
  };
}

/** Delete every line the selection intersects. */
export function deleteSelectedLines(value: string, selection: TextSelection): TextEdit {
  const { lines, starts, first, last } = affectedLines(value, selection);
  const remaining = [...lines.slice(0, first), ...lines.slice(last + 1)];
  const nextValue = remaining.join('\n');
  if (remaining.length === 0) return { value: '', selection: { start: 0, end: 0 } };
  const caret = Math.min(starts[first] ?? 0, nextValue.length);
  return { value: nextValue, selection: { start: caret, end: caret } };
}

/** Insert a blank line below the selection, indented like its last line. */
export function insertLineBelow(value: string, selection: TextSelection): TextEdit {
  const { lines, starts, last } = affectedLines(value, selection);
  const indent = indentOf(lines[last] ?? '');
  const at = (starts[last] ?? 0) + (lines[last] ?? '').length;
  const inserted = `\n${indent}`;
  const caret = at + inserted.length;
  return {
    value: value.slice(0, at) + inserted + value.slice(at),
    selection: { start: caret, end: caret },
  };
}

/** Insert an indented blank line above the selection's first line. */
export function insertLineAbove(value: string, selection: TextSelection): TextEdit {
  const { lines, starts, first } = affectedLines(value, selection);
  const indent = indentOf(lines[first] ?? '');
  const at = starts[first] ?? 0;
  const inserted = `${indent}\n`;
  const caret = at + indent.length;
  return {
    value: value.slice(0, at) + inserted + value.slice(at),
    selection: { start: caret, end: caret },
  };
}

/**
 * Toggle line comments on the intersected lines. Commenting inserts the
 * marker plus one space after the indentation. Uncommenting removes the
 * marker plus one following space, so a second toggle restores the text.
 */
// fallow-ignore-next-line complexity
export function toggleLineComments(
  value: string,
  selection: TextSelection,
  path: string
): TextEdit | null {
  const { lines, starts, first, last } = affectedLines(value, selection);
  const marker = isPythonPath(path) ? '#' : '//';
  const active: number[] = [];
  for (let i = first; i <= last; i += 1) {
    if ((lines[i] ?? '').trim().length > 0) active.push(i);
  }
  if (active.length === 0) return null;
  const allCommented = active.every((i) => {
    const line = lines[i] ?? '';
    return line.slice(indentOf(line).length).startsWith(marker);
  });
  const edits: PointEdit[] = [];
  for (const i of active) {
    const line = lines[i] ?? '';
    const indentLength = indentOf(line).length;
    const at = (starts[i] ?? 0) + indentLength;
    if (allCommented) {
      const removed = marker.length + (line[indentLength + marker.length] === ' ' ? 1 : 0);
      edits.push({ at, removed, inserted: 0 });
      lines[i] = line.slice(0, indentLength) + line.slice(indentLength + removed);
    } else {
      const inserted = `${marker} `;
      edits.push({ at, removed: 0, inserted: inserted.length });
      lines[i] = line.slice(0, indentLength) + inserted + line.slice(indentLength);
    }
  }
  return { value: lines.join('\n'), selection: mapSelection(selection, edits) };
}

/**
 * Smart Home target: the first press lands on the first non-whitespace
 * character; a press already there lands at column 0. On an all-whitespace
 * line the first non-whitespace position is the line end.
 */
export function smartHomeCaret(value: string, caret: number): number {
  const { lines, starts } = linesOf(value);
  const index = lineIndexAt(starts, caret);
  const lineStart = starts[index] ?? 0;
  const line = lines[index] ?? '';
  const firstNonWhitespace = lineStart + indentOf(line).length;
  return caret === firstNonWhitespace ? lineStart : firstNonWhitespace;
}

/**
 * Auto-close a typed opener or quote. With a selection the pair wraps the
 * selection. At a collapsed caret a matching closer or quote immediately
 * ahead is stepped over instead of inserted.
 */
// fallow-ignore-next-line complexity
export function applyTypedPair(
  value: string,
  selection: TextSelection,
  typed: string
): TextEdit | null {
  const closer = OPEN_TO_CLOSE[typed];
  const collapsed = selection.start === selection.end;
  const isCloser = CLOSERS.has(typed);
  const isQuote = typed === '"' || typed === "'";
  if (collapsed && (isCloser || isQuote) && value[selection.start] === typed) {
    const caret = selection.start + 1;
    return { value, selection: { start: caret, end: caret } };
  }
  if (closer === undefined) return null;
  if (!collapsed) {
    const next =
      value.slice(0, selection.start) +
      typed +
      value.slice(selection.start, selection.end) +
      closer +
      value.slice(selection.end);
    return {
      value: next,
      selection: { start: selection.start + 1, end: selection.end + 1 },
    };
  }
  // VSCode does not auto-close a quote after a word character, so an
  // apostrophe typed inside a word (don + ') inserts only the quote.
  // Quotes still pair at the start of text and after whitespace,
  // openers, or punctuation. Brackets keep unconditional pairing.
  if (isQuote && selection.start > 0 && WORD_CHARACTER.test(value[selection.start - 1] ?? '')) {
    return null;
  }
  const caret = selection.start + 1;
  return {
    value: value.slice(0, selection.start) + typed + closer + value.slice(selection.end),
    selection: { start: caret, end: caret },
  };
}

/** Backspace between an empty pair removes both characters. */
// fallow-ignore-next-line complexity
export function applyPairBackspace(value: string, selection: TextSelection): TextEdit | null {
  if (selection.start !== selection.end || selection.start === 0) return null;
  const opener = value[selection.start - 1] ?? '';
  if (OPEN_TO_CLOSE[opener] === undefined || OPEN_TO_CLOSE[opener] !== value[selection.start]) {
    return null;
  }
  const caret = selection.start - 1;
  return {
    value: value.slice(0, caret) + value.slice(selection.start + 1),
    selection: { start: caret, end: caret },
  };
}
