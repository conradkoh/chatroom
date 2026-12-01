/**
 * Reader-side title flattening for a document's leading heading.
 *
 * The reported symptom: a document whose first line is `# Trio coordinator handoff budget to ` +
 * a backtick-quoted `specifier` rendered that word as a smaller monospace chip inside the H1,
 * directly under `DocumentTitleBlock`, which already shows the same string as plain text. The
 * heading itself stays — the header label is truncated at 80 characters and may be a supplied
 * `--description`, so dropping the H1 could delete the only complete title. Only the leading
 * heading's inline markup is flattened; a later heading and every body code span keep their
 * normal rendering.
 *
 * Two rules pick the target line, mirroring the backend preview source rule in
 * `documentPreviewSource`: a closed initial YAML frontmatter block is skipped, then blank lines,
 * then the first non-blank line is the candidate. An unclosed frontmatter block, a leading fence,
 * prose-first content or a `##` first block leave the body byte-for-byte unchanged.
 *
 * Deliberately independent of `timeline/plainTextPreview.ts`: that converter strips heading and
 * list markers, drops fenced blocks and caps at 240 code points for a collapsed two-line preview,
 * which is the wrong job for one already-isolated heading. Neither module imports the other.
 *
 * Pure string module: no React, no Markdown renderer, no data read.
 */

/** An ATX H1 line: `#` then whitespace, capturing the heading's own text. */
const ATX_H1 = /^#\s+(.*)$/;

/**
 * Flattens one line of inline markdown to plain text.
 *
 * Images and links run before code spans so their brackets cannot leak; emphasis keeps
 * `snake_case`, `__init__` and `2 * 3` intact because underscore emphasis only counts when it
 * wraps whitespace-separated text.
 */
function flattenInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
    .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/g, (match, inner: string) =>
      /\s/.test(inner) ? inner : match
    )
    .replace(/(?<![\w*_])\*(?!\*)(?=\S)(.+?)(?<=\S)\*(?![\w*_])/g, '$1')
    .replace(/(?<![\w*_])_(?!_)(?=\S)(.+?)(?<=\S)_(?![\w*_])/g, '$1')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One source line without its carriage return, so a CRLF file follows the same rules. */
function lineText(lines: readonly string[], index: number): string {
  return (lines[index] ?? '').replace(/\r$/, '');
}

/**
 * Index of the first line after a closed initial frontmatter block: `0` when the document does
 * not open with `---`, the line after the closing `---` when it does, and `-1` when it opens with
 * a `---` that is never closed (an unclosed block is content, not frontmatter).
 */
function afterClosedFrontmatter(lines: readonly string[]): number {
  if (lineText(lines, 0).trim() !== '---') return 0;
  const closeIndex = lines.findIndex(
    (line, lineIndex) => lineIndex > 0 && line.replace(/\r$/, '').trim() === '---'
  );
  return closeIndex === -1 ? -1 : closeIndex + 1;
}

/**
 * Index of the first non-blank line after a closed initial frontmatter block, `lines.length` when
 * every remaining line is blank, or `-1` for an unclosed frontmatter block.
 */
function leadingLineIndex(lines: readonly string[]): number {
  let index = afterClosedFrontmatter(lines);
  if (index === -1) return -1;
  while (index < lines.length && lineText(lines, index).trim() === '') index += 1;
  return index;
}

/** The flattened heading line, or `null` when the line is not an H1 or is already plain text. */
function flattenedHeadingLine(line: string): string | null {
  const match = line.match(ATX_H1);
  if (!match) return null;
  const flattened = flattenInlineMarkdown(match[1]);
  if (flattened === match[1]) return null; // already plain: the file stays byte-identical
  return `# ${flattened}`;
}

/** Re-applies the source line's carriage return so a CRLF document stays byte-for-byte on CRLF. */
function withCarriageReturn(text: string, sourceLine: string): string {
  return sourceLine.endsWith('\r') ? `${text}\r` : text;
}

/**
 * Rewrites *only* the document's leading ATX H1 so its inline markup renders as plain text. The
 * heading marker, the heading element, its position and every other line stay unchanged; content
 * whose leading line is not an H1 is returned byte-for-byte.
 */
export function flattenLeadingHeading(content: string): string {
  if (content === '') return content;

  const lines = content.split('\n');
  const index = leadingLineIndex(lines);
  // `leadingLineIndex` also returns `lines.length` for blank-only tails; `lineText` reads that as
  // an empty line, which is not an H1, so the content falls through unchanged below.
  const heading = index < 0 ? null : flattenedHeadingLine(lineText(lines, index));
  if (heading === null) return content;

  lines[index] = withCarriageReturn(heading, lines[index]);
  return lines.join('\n');
}
