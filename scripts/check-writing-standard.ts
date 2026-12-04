#!/usr/bin/env bun

/**
 * Writing-standard checker (mechanical findings only).
 *
 * Scans every Git-tracked Markdown file in the checkout and counts three mechanical findings in
 * its prose: sentences above 25 words, apostrophe contractions, and hedged requirement verbs.
 * Fenced code, inline code, tables, and URL text are not prose and are skipped.
 *
 * Normal mode fails when a file has more findings than its entry in
 * `scripts/writing-standard-baseline.json`. `--update-baseline` rewrites that file from the
 * current counts. Human review still covers vocabulary, meaning, and plain language.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type WritingRule = 'sentence-over-25-words' | 'contraction' | 'hedged-requirement-verb';

/** Total findings per repository path. Absent paths count as zero. */
export type Baseline = Record<string, number>;

type Findings = ReadonlyMap<string, readonly WritingRule[]>;
type Fence = { readonly char: '`' | '~'; readonly length: number };
/** A fence with the blockquote depth and list body indentation of the container it opened in. */
type OpenFence = Fence & { readonly quoteDepth: number; readonly listIndent: number };

const BASELINE_PATH = 'scripts/writing-standard-baseline.json';
const UPDATE_FLAG = '--update-baseline';
const IGNORED_PREFIX = '.chatroom/';
const MAX_SENTENCE_WORDS = 25;

/**
 * Opening fence: up to three spaces of indentation, a run of at least three backticks or tildes,
 * then the info string. Tabs are expanded before this runs, so four spaces is indented code.
 */
const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** One blockquote marker at the start of a line, with its optional following space. */
const FENCE_QUOTE_MARKER = /^ {0,3}> ?/;
/** A list marker and its one to four spaces of padding when a fence follows, such as `- ` or `1. `. */
const LIST_FENCE_PREFIX = /^ {0,3}(?:[-*+]|\d{1,9}[.)]) {1,4}(?=[`~])/;
/** Delimiter row of a GFM table; it must contain a pipe so setext underlines do not match. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const INDENTED_BLOCK = /^(?: {4}|\t)/;
const INLINE_CODE = /(`+)[\s\S]*?(?<!`)\1(?!`)/g;
/** A character that can end a link destination at depth zero: a closing parenthesis or whitespace. */
const DESTINATION_END = /[\s)]/;
/**
 * The close after a link destination: a `)`, or whitespace, an optional double-quoted, single-quoted,
 * or parenthesized title, and a `)`. Backslash pairs stay inside the quoted text.
 */
const LINK_DESTINATION_CLOSE =
  /^(?:\)|\s+(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))\s*)?\))/;
const LINK_LABEL = /\[([^\]]*)\]/g;
const BARE_URL = /(?:https?|ftp):\/\/[^\s<>]+|www\.[^\s<>]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?)\]"'’]*$/;
const QUOTE_PREFIX = /^\s*(?:>\s?)+/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const CONTRACTION =
  /\b(?:[a-z]+n['’]t|(?:i|you|he|she|it|we|they|that|there|here|what|who|where|when|how|let)['’](?:m|re|s|ll|d|ve))\b/gi;
const HEDGE = /\b(?:should|may|might|could|consider)\b/gi;

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

// ---------------------------------------------------------------------------
// Markdown structure: fenced code, tables, and prose units
// ---------------------------------------------------------------------------

function fenceFromRun(run: string, info: string): Fence | null {
  if (run.startsWith('`') && info.includes('`')) return null;
  return { char: run.startsWith('`') ? '`' : '~', length: run.length };
}

/** The fence a line opens, or `null` when the line is not an opening fence. */
function fenceOf(line: string): Fence | null {
  const match = FENCE_OPENER.exec(line);
  return match === null ? null : fenceFromRun(match[1] ?? '', match[2] ?? '');
}

/** Whether a line closes the fence: up to three spaces, a run as long as the opener, nothing else. */
function closesFence(line: string, fence: Fence): boolean {
  const run = /^ {0,3}(`{3,}|~{3,}) *$/.exec(line)?.[1];
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length;
}

/** Removes `depth` blockquote markers, or returns `undefined` when the line lacks one. */
function stripQuoteMarkers(line: string, depth: number): string | undefined {
  let rest = line;
  for (let level = 0; level < depth; level += 1) {
    const marker = FENCE_QUOTE_MARKER.exec(rest);
    if (marker === null) return undefined;
    rest = rest.slice(marker[0].length);
  }
  return rest;
}

/** Removes every leading blockquote marker, counting them as the container depth. */
function consumeQuoteMarkers(line: string): { rest: string; depth: number } {
  const marker = FENCE_QUOTE_MARKER.exec(line);
  if (marker === null) return { rest: line, depth: 0 };
  const inner = consumeQuoteMarkers(line.slice(marker[0].length));
  return { rest: inner.rest, depth: inner.depth + 1 };
}

/** The fence a line opens after any blockquote markers and list marker, or `null`. */
function openFence(line: string): OpenFence | null {
  const { rest, depth } = consumeQuoteMarkers(line);
  const listIndent = LIST_FENCE_PREFIX.exec(rest)?.[0].length ?? 0;
  const fence = fenceOf(rest.slice(listIndent));
  return fence === null ? null : { ...fence, quoteDepth: depth, listIndent };
}

/** Expands each tab to the next four-column stop, so indentation is measured in columns. */
function expandTabs(line: string): string {
  let added = 0;
  return line.replace(/\t/g, (_tab: string, offset: number) => {
    const width = 4 - ((offset + added) % 4);
    added += width - 1;
    return ' '.repeat(width);
  });
}

/** The count of leading spaces. Tabs are expanded before this runs. */
function leadingSpaces(text: string): number {
  return text.length - text.replace(/^ +/, '').length;
}

/**
 * The fence container body of one line, or `undefined` when the line leaves the container. A blank
 * line stays in the container. A list fence removes exactly its list indent from lines indented to
 * the list body, and any other line leaves the container.
 */
function fenceBody(line: string, fence: OpenFence): string | undefined {
  const inside = stripQuoteMarkers(line, fence.quoteDepth);
  if (inside === undefined || inside.trim() === '') return inside;
  return leadingSpaces(inside) < fence.listIndent ? undefined : inside.slice(fence.listIndent);
}

/**
 * Advances the fence state past one line. A line inside or opening a fence is blank. A line that
 * leaves the container of an open fence closes that fence and is scanned as a new line.
 */
function scanFenceLine(
  line: string,
  fence: OpenFence | null
): { blank: boolean; fence: OpenFence | null } {
  if (fence !== null) {
    const body = fenceBody(line, fence);
    if (body !== undefined) {
      return { blank: true, fence: closesFence(body, fence) ? null : fence };
    }
  }
  const opening = openFence(line);
  return { blank: opening !== null, fence: opening };
}

/**
 * Blanks fenced code blocks, keeping one blank line in place of each removed line. The fence scan
 * reads the tab-expanded line; the kept prose is the original line.
 */
function stripFencedCode(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let fence: OpenFence | null = null;
  for (const line of lines) {
    const state = scanFenceLine(expandTabs(line), fence);
    kept.push(state.blank ? '' : line);
    fence = state.fence;
  }
  return kept;
}

/** A GFM delimiter row. It must contain a pipe so a setext underline is not a table. */
function isTableDelimiter(line: string): boolean {
  return line.includes('|') && TABLE_DELIMITER.test(line);
}

/**
 * Cell count of a table row after its optional outer pipes. Escaped pipes and escaped backslashes
 * are not cell separators.
 */
function countTableColumns(line: string): number {
  const row = line.trim().replace(/\\[\\|]/g, 'x');
  return row.replace(/^\||\|$/g, '').split('|').length;
}

/** Block starts that end a table: heading, list item, quote, thematic break, indented, or HTML. */
const BLOCK_STARTS: readonly RegExp[] = [
  /^ {0,3}#{1,6}(?:[ \t]|$)/,
  /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/,
  QUOTE_PREFIX,
  THEMATIC_BREAK,
  INDENTED_BLOCK,
  /^ {0,3}<(?:!--|\?|!\[CDATA\[|![A-Z]|\/?[A-Za-z][\w-]*(?=[ \t/>]|$))/,
];

function startsBlock(line: string): boolean {
  return BLOCK_STARTS.some((start) => start.test(line));
}

/** A line that can be a table header: text that is not a lone pipe and does not start a block. */
function isTableHeader(line: string): boolean {
  const text = line.trim();
  return text !== '' && text !== '|' && !startsBlock(line);
}

/** Whether a header line and the line after it start a table: a pipe delimiter and equal counts. */
function startsTable(header: string, delimiter: string): boolean {
  return (
    isTableHeader(header) &&
    isTableDelimiter(delimiter) &&
    countTableColumns(header) === countTableColumns(delimiter)
  );
}

/**
 * A table body row. A row needs a pipe, except in a one-column table, where pipe-free text up to a
 * blank line or a new block is still part of the table body. A block start ends the table first.
 */
function isTableRow(line: string, columns: number): boolean {
  if (line.trim() === '' || startsBlock(line)) return false;
  return columns === 1 || line.includes('|');
}

/** Index of the first line after the table whose header is at `start`. */
function tableEnd(lines: readonly string[], start: number, columns: number): number {
  let end = start + 2;
  while (isTableRow(lines[end] ?? '', columns)) end += 1;
  return end;
}

/**
 * Blanks the table that starts at `index`, if one does. Returns the index where scanning resumes:
 * the first line after the blanked table, or the next line when no table starts at `index`.
 */
function skipTableAt(kept: string[], index: number): number {
  const delimiter = kept[index + 1] ?? '';
  if (!startsTable(kept[index] ?? '', delimiter)) return index + 1;
  const end = tableEnd(kept, index, countTableColumns(delimiter));
  kept.fill('', index, end);
  return end;
}

/** Blanks GFM tables: a header row, a delimiter row, and the rows that follow. */
function stripTables(lines: readonly string[]): string[] {
  const kept = [...lines];
  let index = 0;
  while (index < kept.length - 1) index = skipTableAt(kept, index);
  return kept;
}

/** The captured text when the pattern matches the line, otherwise `undefined`. */
function captured(pattern: RegExp, line: string): string | undefined {
  return pattern.exec(line)?.[1];
}

/**
 * Expands one line into block lines. A heading and a list item each start a unit: a blank line
 * before and after a heading isolates it, and a blank line before a list item starts its unit.
 */
function blockLines(line: string): string[] {
  const heading = captured(HEADING, line);
  if (heading !== undefined) return ['', heading, ''];
  const item = captured(LIST_ITEM, line);
  return item === undefined ? [line] : ['', item];
}

/**
 * Groups prose into units. Soft-wrapped lines join the unit they continue; a blank line ends it.
 */
function toUnits(lines: readonly string[]): string[] {
  const units: string[][] = [[]];
  for (const block of lines.flatMap((line) => blockLines(line.replace(QUOTE_PREFIX, '')))) {
    const text = block.trim();
    if (text === '') {
      units.push([]);
    } else {
      units[units.length - 1]?.push(text);
    }
  }
  return units.map((unit) => unit.join(' '));
}

// ---------------------------------------------------------------------------
// Prose findings
// ---------------------------------------------------------------------------

/**
 * The index of the next destination character. A backslash escape of a parenthesis or of a
 * backslash is two characters, so an escaped backslash cannot escape the destination's close.
 */
function nextDestinationIndex(unit: string, index: number): number {
  const escaped = unit.charAt(index) === '\\' && /[\\()]/.test(unit.charAt(index + 1));
  return index + (escaped ? 2 : 1);
}

/** The parenthesis depth after one destination character. */
function nextDestinationDepth(char: string, depth: number): number {
  if (char === '(') return depth + 1;
  if (char === ')') return depth - 1;
  return depth;
}

/** The offset after the destination's close, which starts at `index`, or `undefined` if invalid. */
function destinationCloseEnd(unit: string, index: number): number | undefined {
  const close = LINK_DESTINATION_CLOSE.exec(unit.slice(index));
  return close === null ? undefined : index + close[0].length;
}

/**
 * The offset just after the `)` that closes the inline link destination whose text starts at
 * `start`, or `undefined` when the destination has no complete close or an invalid tail. Nested
 * parentheses and escaped parentheses belong to the destination.
 */
function linkDestinationEnd(unit: string, start: number): number | undefined {
  let depth = 0;
  for (let index = start; index < unit.length; index = nextDestinationIndex(unit, index)) {
    const char = unit.charAt(index);
    if (depth === 0 && DESTINATION_END.test(char)) return destinationCloseEnd(unit, index);
    depth = nextDestinationDepth(char, depth);
  }
  return undefined;
}

/**
 * Removes each link destination, keeping the text up to and including its `]`. Text after the
 * destination's true close is kept. A candidate without a valid close is kept as written.
 */
function stripLinkDestinations(unit: string): string {
  let kept = '';
  let copied = 0;
  let search = 0;
  for (
    let opener = unit.indexOf('](', search);
    opener !== -1;
    opener = unit.indexOf('](', search)
  ) {
    const end = linkDestinationEnd(unit, opener + 2);
    if (end === undefined) {
      search = opener + 2;
    } else {
      kept += unit.slice(copied, opener + 1);
      copied = end;
      search = end;
    }
  }
  return kept + unit.slice(copied);
}

/** Removes inline code, link destinations and bare URLs, keeping link labels and punctuation. */
function stripNonProse(unit: string): string {
  const withoutCode = unit.replace(INLINE_CODE, ' ');
  const withoutDestinations = stripLinkDestinations(withoutCode);
  const withoutLabelBrackets = withoutDestinations.replace(LINK_LABEL, '$1');
  return withoutLabelBrackets.replace(BARE_URL, (match) => {
    return TRAILING_PUNCTUATION.exec(match)?.[0] ?? '';
  });
}

function countWords(sentence: string): number {
  return sentence.match(WORD)?.length ?? 0;
}

/** Returns one finding for each sentence in the prose that has more than 25 words. */
function sentenceFindings(prose: string): WritingRule[] {
  return [...sentenceSegmenter.segment(prose)]
    .filter(({ segment }) => countWords(segment) > MAX_SENTENCE_WORDS)
    .map(() => 'sentence-over-25-words');
}

/** Returns one finding for each occurrence of a rule's pattern in the prose. */
function patternFindings(prose: string, pattern: RegExp, rule: WritingRule): WritingRule[] {
  return [...prose.matchAll(pattern)].map(() => rule);
}

/** Counts the mechanical writing-standard findings in one Markdown document. */
export function collectViolations(markdown: string): WritingRule[] {
  const lines = stripTables(stripFencedCode(markdown.split(/\r?\n/)));
  return toUnits(lines).flatMap((unit) => {
    const prose = stripNonProse(unit);
    return [
      ...sentenceFindings(prose),
      ...patternFindings(prose, CONTRACTION, 'contraction'),
      ...patternFindings(prose, HEDGE, 'hedged-requirement-verb'),
    ];
  });
}

// ---------------------------------------------------------------------------
// Git, files, and baseline
// ---------------------------------------------------------------------------

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Reads one tracked Markdown file from the working tree. Returns `undefined` when the indexed
 * path is absent from the working tree; any other read failure is surfaced.
 */
function readTrackedFile(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw new Error(`cannot read ${path}: ${String(error)}`);
  }
}

function isScannable(path: string): boolean {
  return path !== '' && !path.startsWith(IGNORED_PREFIX);
}

/** Scans each Git-tracked Markdown path except `.chatroom/`. Untracked files are never read. */
function scanTrackedMarkdown(root: string): Map<string, WritingRule[]> {
  const listing = runGit(root, ['ls-files', '-z', '--', '*.md']);
  const findings = new Map<string, WritingRule[]>();
  for (const path of listing.split('\0').filter(isScannable)) {
    const markdown = readTrackedFile(root, path);
    if (markdown !== undefined) findings.set(path, collectViolations(markdown));
  }
  return findings;
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isCountMap(value: unknown): value is Baseline {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(isCount)
  );
}

function readBaselineText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    const reason = isMissingFile(error)
      ? 'is missing; run with --update-baseline to create it'
      : String(error);
    throw new Error(`cannot read baseline ${BASELINE_PATH}: ${reason}`);
  }
}

function parseBaseline(raw: string): Baseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`baseline ${BASELINE_PATH} is not valid JSON: ${String(error)}`);
  }
  if (!isCountMap(parsed)) {
    throw new Error(`baseline ${BASELINE_PATH} must map each path to a non-negative integer`);
  }
  return parsed;
}

/** Positive totals only, keyed by repository path in sorted order. */
function positiveBaseline(findings: Findings): Baseline {
  const totals = sortedStrings(findings.keys()).map((path): [string, number] => [
    path,
    findings.get(path)?.length ?? 0,
  ]);
  return Object.fromEntries(totals.filter(([, total]) => total > 0));
}

function writeBaseline(root: string, findings: Findings): number {
  const baseline = positiveBaseline(findings);
  const path = join(root, BASELINE_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(
    `writing-standard: wrote ${Object.keys(baseline).length} baseline entries to ${BASELINE_PATH}`
  );
  return 0;
}

// ---------------------------------------------------------------------------
// Reporting and entry point
// ---------------------------------------------------------------------------

function formatRuleCounts(rules: readonly WritingRule[]): string {
  const counts = new Map<string, number>();
  for (const rule of rules) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return sortedStrings(counts.keys())
    .map((rule) => `${rule}: ${counts.get(rule) ?? 0}`)
    .join(', ');
}

function reportExceeding(paths: readonly string[], findings: Findings, baseline: Baseline): void {
  for (const path of paths) {
    const rules = findings.get(path) ?? [];
    console.error(
      `${path}: ${rules.length} findings, baseline ${baseline[path] ?? 0} (${formatRuleCounts(rules)})`
    );
  }
  console.error(
    `writing-standard: ${paths.length} file(s) exceed the baseline. Rewrite the new text to the standard.`
  );
}

function checkAgainstBaseline(root: string, findings: Findings): number {
  const baseline = parseBaseline(readBaselineText(join(root, BASELINE_PATH)));
  const exceeding = sortedStrings(findings.keys()).filter(
    (path) => (findings.get(path)?.length ?? 0) > (baseline[path] ?? 0)
  );

  if (exceeding.length > 0) {
    reportExceeding(exceeding, findings, baseline);
    return 1;
  }
  console.log(`writing-standard: ok, ${findings.size} tracked Markdown file(s) within baseline`);
  return 0;
}

/**
 * Runs the checker in the Git checkout at the current working directory.
 * Returns the process exit status: 0 when no file exceeds its baseline, 1 otherwise or on error.
 */
export function main(updateBaseline: boolean): number {
  try {
    const root = runGit(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    const findings = scanTrackedMarkdown(root);
    return updateBaseline ? writeBaseline(root, findings) : checkAgainstBaseline(root, findings);
  } catch (error) {
    console.error(`writing-standard: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function runFromArguments(args: readonly string[]): number {
  const unknown = args.filter((arg) => arg !== UPDATE_FLAG);
  if (unknown.length > 0) {
    console.error(`writing-standard: unknown argument ${unknown.join(' ')}; usage: ${UPDATE_FLAG}`);
    return 1;
  }
  return main(args.includes(UPDATE_FLAG));
}

if (import.meta.main) {
  process.exitCode = runFromArguments(process.argv.slice(2));
}
