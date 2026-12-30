export interface ImportContext {
  token: string;
  start: number;
  end: number;
}

export function detectImportContext(value: string, caret: number): ImportContext | null {
  const clamped = Math.max(0, Math.min(caret, value.length));
  const lineStart = value.lastIndexOf('\n', clamped - 1) + 1;
  let lineEnd = value.indexOf('\n', clamped);
  if (lineEnd === -1) lineEnd = value.length;
  const line = value.slice(lineStart, lineEnd);
  const caretInLine = clamped - lineStart;

  // Quoted import (TS/Go): import ... from '...' | import '...' | import "..."
  const quoteRegex = /'([^'\n]*)'|"([^"\n]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = quoteRegex.exec(line)) !== null) {
    const full = m[0];
    const contentStart = m.index + 1;
    const contentEnd = m.index + full.length - 1;
    if (caretInLine >= contentStart && caretInLine <= contentEnd) {
      const before = line.slice(0, m.index);
      if (!/\bimport\b/.test(before)) continue;
      const token = line.slice(contentStart, caretInLine);
      return { token, start: lineStart + contentStart, end: lineStart + contentEnd };
    }
  }
  // Unterminated quote while typing: opening quote before caret, no close yet.
  if (/\bimport\b/.test(line.slice(0, caretInLine))) {
    const openIdx = Math.max(line.lastIndexOf("'", caretInLine - 1), line.lastIndexOf('"', caretInLine - 1));
    if (openIdx >= 0) {
      const quote = line[openIdx];
      const afterOpen = line.slice(openIdx + 1);
      if (!afterOpen.includes(quote)) {
        const token = line.slice(openIdx + 1, caretInLine);
        return { token, start: lineStart + openIdx + 1, end: lineStart + line.length };
      }
    }
  }

  // Python: from X import ... | import X  (token is word/dots up to caret, extend to word end)
  const prefix = line.slice(0, caretInLine);
  const pyMatch = /(?:^|\s)(?:from|import)\s+([A-Za-z0-9_.]*)$/.exec(prefix);
  if (pyMatch) {
    const token = pyMatch[1] ?? '';
    const tokenStartInLine = caretInLine - token.length;
    let tokenEndInLine = caretInLine;
    while (
      tokenEndInLine < line.length &&
      /[A-Za-z0-9_.]/.test(line.charAt(tokenEndInLine))
    )
      tokenEndInLine++;
    return {
      token,
      start: lineStart + tokenStartInLine,
      end: lineStart + tokenEndInLine,
    };
  }
  return null;
}

export function suggestImportPaths(
  sketchFiles: readonly string[],
  token: string,
  currentPath: string
): string[] {
  const normalized = token.replace(/^\.\//, '');
  const lastSeg = normalized.split('/').pop() ?? normalized;
  const candidates = sketchFiles.filter((p) => p !== currentPath);
  const scored = candidates
    .filter((p) => {
      if (!normalized) return true;
      const lowerPath = p.toLowerCase();
      return (
        lowerPath.includes(normalized.toLowerCase()) ||
        (lastSeg.length > 0 && lowerPath.includes(lastSeg.toLowerCase()))
      );
    })
    .map((p) => {
      const isPrefix =
        p.toLowerCase().startsWith(normalized.toLowerCase()) ||
        (p.split('/').pop() ?? '').toLowerCase().startsWith(lastSeg.toLowerCase());
      return { p, rank: normalized && isPrefix ? 0 : 1 };
    })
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
