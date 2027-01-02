export interface ImportContext {
  token: string;
  start: number;
  end: number;
}

function isBetween(value: number, start: number, end: number): boolean {
  return value >= start && value <= end;
}

// Quoted import (TS/Go): import ... from '...' | import '...' | import "..."
function quotedImportContext(
  line: string,
  caretInLine: number,
  lineStart: number
): ImportContext | null {
  const quoteRegex = /'([^'\n]*)'|"([^"\n]*)"/g;
  for (const match of line.matchAll(quoteRegex)) {
    const contentStart = match.index + 1;
    const contentEnd = match.index + match[0].length - 1;
    if (!isBetween(caretInLine, contentStart, contentEnd)) continue;
    if (!/\bimport\b/.test(line.slice(0, match.index))) continue;
    const token = line.slice(contentStart, caretInLine);
    return { token, start: lineStart + contentStart, end: lineStart + contentEnd };
  }
  return null;
}

// Unterminated quote while typing: opening quote before caret, no close yet.
function unterminatedImportContext(
  line: string,
  caretInLine: number,
  lineStart: number
): ImportContext | null {
  if (!/\bimport\b/.test(line.slice(0, caretInLine))) return null;
  const openIdx = Math.max(
    line.lastIndexOf("'", caretInLine - 1),
    line.lastIndexOf('"', caretInLine - 1)
  );
  if (openIdx < 0) return null;
  const quote = line[openIdx];
  // A quote before the caret opens a string only when an odd count of that
  // quote precedes the caret. An even count means the last quote closed a string.
  const quoteCount = line.slice(0, caretInLine).split(quote).length - 1;
  if (quoteCount % 2 === 0) return null;
  const token = line.slice(openIdx + 1, caretInLine);
  return { token, start: lineStart + openIdx + 1, end: lineStart + line.length };
}

function isImportPathCharAt(line: string, index: number): boolean {
  return index < line.length && /[A-Za-z0-9_.]/.test(line.charAt(index));
}

// Python: from X import ... | import X  (token is word/dots up to caret, extend to word end)
function pythonImportContext(
  line: string,
  caretInLine: number,
  lineStart: number
): ImportContext | null {
  const prefix = line.slice(0, caretInLine);
  const pyMatch = /(?:^|\s)(?:from|import)\s+([A-Za-z0-9_.]*)$/.exec(prefix);
  if (!pyMatch) return null;
  const token = pyMatch[1] ?? '';
  const tokenStartInLine = caretInLine - token.length;
  let tokenEndInLine = caretInLine;
  while (isImportPathCharAt(line, tokenEndInLine)) tokenEndInLine++;
  return {
    token,
    start: lineStart + tokenStartInLine,
    end: lineStart + tokenEndInLine,
  };
}

export function detectImportContext(value: string, caret: number): ImportContext | null {
  const clamped = Math.max(0, Math.min(caret, value.length));
  const lineStart = value.lastIndexOf('\n', clamped - 1) + 1;
  let lineEnd = value.indexOf('\n', clamped);
  if (lineEnd === -1) lineEnd = value.length;
  const line = value.slice(lineStart, lineEnd);
  const caretInLine = clamped - lineStart;
  return (
    quotedImportContext(line, caretInLine, lineStart) ??
    unterminatedImportContext(line, caretInLine, lineStart) ??
    pythonImportContext(line, caretInLine, lineStart)
  );
}

/**
 * True when the user typed a filter for the import-path popup.
 * An empty or whitespace-only token opens no popup and takes no key.
 * `./` is a real query: it asks for every sibling path.
 */
export function hasImportSuggestionQuery(token: string): boolean {
  return token.trim().length > 0;
}

// Callers gate on hasImportSuggestionQuery, so an empty token never reaches
// this matcher. When it does run, an empty normalized token matches every
// path: every string includes ''.
function importPathMatchesToken(
  lowerPath: string,
  lowerNormalized: string,
  lowerLastSeg: string
): boolean {
  return (
    lowerPath.includes(lowerNormalized) ||
    (lowerLastSeg.length > 0 && lowerPath.includes(lowerLastSeg))
  );
}

function importPathRank(
  lowerPath: string,
  lowerNormalized: string,
  lowerLastSeg: string,
  canBePrefix: boolean
): number {
  const lowerBaseName = lowerPath.slice(lowerPath.lastIndexOf('/') + 1);
  const isPrefix = lowerPath.startsWith(lowerNormalized) || lowerBaseName.startsWith(lowerLastSeg);
  return canBePrefix && isPrefix ? 0 : 1;
}

export function suggestImportPaths(
  sketchFiles: readonly string[],
  token: string,
  currentPath: string
): string[] {
  const normalized = token.replace(/^\.\//, '');
  const lastSeg = normalized.split('/').pop() ?? normalized;
  const lowerNormalized = normalized.toLowerCase();
  const lowerLastSeg = lastSeg.toLowerCase();
  const candidates = sketchFiles.filter((p) => p !== currentPath);
  const scored = candidates
    .filter((p) => importPathMatchesToken(p.toLowerCase(), lowerNormalized, lowerLastSeg))
    .map((p) => ({
      p,
      rank: importPathRank(p.toLowerCase(), lowerNormalized, lowerLastSeg, normalized.length > 0),
    }))
    .sort((a, b) => a.rank - b.rank || a.p.localeCompare(b.p));
  return scored.slice(0, 5).map((s) => s.p);
}

export function applyImportSuggestion(
  value: string,
  context: ImportContext,
  suggestion: string
): { value: string; caret: number } {
  const next = value.slice(0, context.start) + suggestion + value.slice(context.end);
  return { value: next, caret: context.start + suggestion.length };
}

/**
 * Caret index in the new value after the user accepts `insertedPath`.
 * A quote at `context.end` is the closing quote: move the caret past it so the
 * next typed character stays outside the string. Without a closing quote the
 * caret stays after the path.
 */
export function caretAfterAcceptedImport(
  value: string,
  context: ImportContext,
  insertedPath: string
): number {
  const afterPath = context.start + insertedPath.length;
  const closing = value.charAt(context.end);
  return closing === "'" || closing === '"' ? afterPath + 1 : afterPath;
}
