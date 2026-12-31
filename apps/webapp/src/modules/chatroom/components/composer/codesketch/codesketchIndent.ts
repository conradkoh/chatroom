/**
 * Pure Enter-key indentation for the codesketch editor.
 *
 * On Enter the new line carries the current line indentation. A line that
 * ends in an open brace, bracket, or parenthesis adds one level. A Python
 * line that ends in a colon adds one level. When the text after the caret
 * starts with a closing character, the new line dedents one level instead.
 * Callers skip this helper during IME composition and for range selections.
 */

export type IndentOnEnterResult = { value: string; caret: number };

const OPENING_CHARS = new Set(['{', '[', '(']);
const CLOSING_CHARS = new Set(['}', ']', ')']);

function indentUnitOf(baseIndent: string): string {
  return baseIndent.includes('\t') ? '\t' : '  ';
}

function dedentOf(baseIndent: string, unit: string): string {
  if (unit === '\t') return baseIndent.endsWith('\t') ? baseIndent.slice(0, -1) : baseIndent;
  return baseIndent.endsWith('  ') ? baseIndent.slice(0, -2) : baseIndent.replace(/ $/, '');
}

function isPythonPath(path: string): boolean {
  return path.endsWith('.py') || path.endsWith('.pyi');
}

function opensLevel(trimmedLine: string, path: string): boolean {
  const last = trimmedLine[trimmedLine.length - 1];
  if (last !== undefined && OPENING_CHARS.has(last)) return true;
  return isPythonPath(path) && last === ':';
}

/**
 * Compute the document and caret after an Enter keypress at `caret`.
 * Return null when the selection is a range; the caller then keeps the
 * default browser behaviour.
 */
// fallow-ignore-next-line complexity
export function applyEnterIndentation(
  value: string,
  caret: number,
  path: string,
  selectionEnd?: number
): IndentOnEnterResult | null {
  if (selectionEnd !== undefined && selectionEnd !== caret) return null;
  const lineStart = value.lastIndexOf('\n', Math.max(0, caret - 1)) + 1;
  const lineBeforeCaret = value.slice(lineStart, caret);
  const baseIndent = lineBeforeCaret.match(/^[ \t]*/)?.[0] ?? '';
  const trimmedLine = lineBeforeCaret.trimEnd();
  const unit = indentUnitOf(baseIndent);

  const afterCaret = value.slice(caret);
  const nextNonSpace = afterCaret.replace(/^[ \t]+/, '');
  const firstAfter = nextNonSpace[0];
  const closingAhead = firstAfter !== undefined && CLOSING_CHARS.has(firstAfter);

  if (closingAhead) {
    // Text waits on this line behind the caret: `foo({|})` splits so the
    // closing character keeps its own line at the dedented level only when
    // the line also opened a level; otherwise carry the base indent.
    if (opensLevel(trimmedLine, path)) {
      const indented = baseIndent + unit;
      const inserted = `\n${indented}\n${baseIndent}`;
      return {
        value: value.slice(0, caret) + inserted + value.slice(caret),
        caret: caret + 1 + indented.length,
      };
    }
    const dedented = dedentOf(baseIndent, unit);
    const inserted = `\n${dedented}`;
    return {
      value: value.slice(0, caret) + inserted + value.slice(caret),
      caret: caret + inserted.length,
    };
  }

  const indent = opensLevel(trimmedLine, path) ? baseIndent + unit : baseIndent;
  const inserted = `\n${indent}`;
  return {
    value: value.slice(0, caret) + inserted + value.slice(caret),
    caret: caret + inserted.length,
  };
}
