// fallow-ignore-file code-duplication
// The fence and bullet helpers mirror parse-plan.ts on purpose (see the header note below).

/**
 * Parse PRD
 *
 * Pure parser for PRD markdown (see `prd-template-spec.ts`). Every consumer — the
 * publish/revise guards, the CLI `document view-template`, future prompts — calls
 * this function instead of re-implementing the template rules.
 *
 * Contract:
 * - Never throws. Malformed input always returns `{ ok: false, errors }`.
 * - Reports *all* errors in one pass, each with a 1-based line number, sorted by
 *   line asc then code asc, so output is deterministic.
 * - The first content line is the H1 title. Every `## ` section appears once, in
 *   `PRD_SECTION_ORDER`. `## Requirements` holds `### Rn — <title>` blocks whose
 *   ids are sequential from R1 and whose bodies are at least one `- ` bullet.
 * - A blank line ends a bullet; text that is neither a heading nor a bullet and
 *   has no open bullet is reported (`PRD_SECTION_ORDER`) rather than guessed at.
 * - Headings and bullets inside fenced code blocks (``` or ~~~) are content. The
 *   fence helpers mirror `parse-plan.ts` and are duplicated on purpose: this
 *   template must be able to change without touching the plan parser.
 * - Input longer than `PRD_MAX_CHARS` returns only `PRD_TOO_LONG` on line 1; the body is not scanned.
 * - Parser data codes reach the state through `record(...)` positionally, so the
 *   backend ConvexError registry scan never reads them as backend error codes.
 */

import {
  PRD_MAX_CHARS,
  PRD_NONE_ALLOWED_SECTIONS,
  PRD_NONE_TOKEN,
  PRD_NO_UI_TOKEN,
  PRD_REQUIREMENT_HEADING_PREFIX,
  PRD_REQUIREMENT_ID_PATTERN,
  PRD_REQUIREMENT_SEPARATOR,
  PRD_REQUIRED_SECTIONS,
  PRD_SECTION_NAMES,
  PRD_SECTION_ORDER,
  type PrdParseErrorCode,
  type PrdSectionName,
} from './prd-template-spec';

export interface ParsedPrdRequirement {
  id: string;
  title: string;
  bullets: string[];
}

/** Every section except `requirements`, which parses into requirement blocks. */
export type PrdListSectionName = Exclude<PrdSectionName, 'requirements'>;

export interface ParsedPrd {
  title: string;
  requirements: ParsedPrdRequirement[];
  sections: Record<PrdListSectionName, string[]>;
}

export interface PrdParseError {
  code: PrdParseErrorCode;
  line: number;
  message: string;
}
export type ParsePrdResult = { ok: true; prd: ParsedPrd } | { ok: false; errors: PrdParseError[] };

interface Bullet {
  text: string;
  line: number;
}
interface RequirementBlock {
  id: string;
  title: string;
  line: number;
  bullets: Bullet[];
}
interface FenceState {
  inFence: boolean;
  fenceChar: string | null;
  fenceLength: number;
  openedAt: number;
}
interface PrdState {
  errors: PrdParseError[];
  title: string | null;
  firstContentSeen: boolean;
  lastSectionRank: number;
  currentSection: PrdSectionName | null;
  currentRequirement: RequirementBlock | null;
  currentBullet: Bullet | null;
  /** The rejected heading already has its error; its body is not reported again. */
  bodyRejected: boolean;
  /** One misplaced-content report per section is enough. */
  orphanReported: boolean;
  sectionHeadings: Map<PrdSectionName, number>;
  sectionBullets: Map<PrdSectionName, Bullet[]>;
  requirementBlocks: RequirementBlock[];
}

const TITLE_PREFIX = '# ';
const SECTION_PREFIX = '## ';
const TITLE_PATTERN = /^#\s+(.+)$/;
/** Splits `R1 — title`: the id is validated by PRD_REQUIREMENT_ID_PATTERN. */
const REQUIREMENT_ENTRY_PATTERN = new RegExp(`^(\\S+)\\s+${PRD_REQUIREMENT_SEPARATOR}\\s+(.+)$`);
const FENCE_OPENER_PATTERN = /^(`{3,}|~{3,})/;
const FENCE_CLOSER_PATTERN = /^(`{3,}|~{3,})$/;

function trimItem(text: string): string {
  return text.replace(/\s+$/, '');
}
function isNoneToken(text: string): boolean {
  return text.trim().toLowerCase() === PRD_NONE_TOKEN.toLowerCase();
}
function isNoUiToken(text: string): boolean {
  return text.trim().toLowerCase() === PRD_NO_UI_TOKEN.toLowerCase();
}
function startsInColumnOne(raw: string): boolean {
  return !/^\s/.test(raw);
}
function lookupSectionName(raw: string): PrdSectionName | null {
  const needle = raw.trim().toLowerCase();
  for (const key of Object.keys(PRD_SECTION_NAMES) as PrdSectionName[]) {
    if (PRD_SECTION_NAMES[key].toLowerCase() === needle) return key;
  }
  return null;
}
function parseRequirementHeading(text: string): { id: string; title: string } | null {
  const match = REQUIREMENT_ENTRY_PATTERN.exec(text.trim());
  if (!match) return null;
  const id = match[1];
  if (!PRD_REQUIREMENT_ID_PATTERN.test(id)) return null;
  const title = match[2].trim();
  return title.length > 0 ? { id, title } : null;
}
function createState(errors: PrdParseError[]): PrdState {
  return {
    errors,
    title: null,
    firstContentSeen: false,
    lastSectionRank: -1,
    currentSection: null,
    currentRequirement: null,
    currentBullet: null,
    bodyRejected: false,
    orphanReported: false,
    sectionHeadings: new Map(),
    sectionBullets: new Map(),
    requirementBlocks: [],
  };
}
function record(state: PrdState, code: PrdParseErrorCode, line: number, message: string): void {
  state.errors.push({ code, line, message });
}

/** A fence closer: a run of the same fence character at least as long as the opener. */
function isFenceCloser(fence: FenceState, trimmed: string): boolean {
  const closer = FENCE_CLOSER_PATTERN.exec(trimmed);
  return (
    closer !== null && closer[1][0] === fence.fenceChar && closer[1].length >= fence.fenceLength
  );
}
/** A fence line: a run of 3+ backticks or tildes at the start of the trimmed line. */
function isFenceLine(fence: FenceState, trimmed: string, line: number): boolean {
  if (!fence.inFence) {
    const opener = FENCE_OPENER_PATTERN.exec(trimmed);
    if (opener === null) return false;
    fence.inFence = true;
    fence.fenceChar = opener[1][0];
    fence.fenceLength = opener[1].length;
    fence.openedAt = line;
    return true;
  }
  if (isFenceCloser(fence, trimmed)) {
    fence.inFence = false;
    fence.fenceChar = null;
  }
  return true;
}

function consumeTitleLine(state: PrdState, trimmed: string, line: number): boolean {
  if (state.firstContentSeen) return false;
  state.firstContentSeen = true;
  const match = TITLE_PATTERN.exec(trimmed);
  if (match) {
    state.title = match[1].trim();
    return true;
  }
  record(state, 'PRD_TITLE_MISSING', line, 'The PRD title must be an H1 on the first line');
  return false;
}

function handleSectionHeading(state: PrdState, text: string, line: number): void {
  state.currentBullet = null;
  state.currentRequirement = null;
  state.bodyRejected = false;
  state.orphanReported = false;

  const name = lookupSectionName(text);
  if (name === null) {
    record(state, 'PRD_SECTION_ORDER', line, `Unrecognised section heading "## ${text.trim()}"`);
    state.currentSection = null;
    return;
  }
  if (state.sectionHeadings.has(name)) {
    record(
      state,
      'PRD_SECTION_ORDER',
      line,
      `Duplicate section heading "## ${PRD_SECTION_NAMES[name]}"`
    );
    state.currentSection = null;
    return;
  }
  const rank = PRD_SECTION_ORDER.indexOf(name);
  if (rank <= state.lastSectionRank) {
    record(
      state,
      'PRD_SECTION_ORDER',
      line,
      `Section heading "## ${PRD_SECTION_NAMES[name]}" is out of order`
    );
    state.currentSection = null;
    return;
  }
  state.sectionHeadings.set(name, line);
  state.lastSectionRank = rank;
  state.currentSection = name;
}

function handleRequirementHeading(state: PrdState, text: string, line: number): void {
  state.currentBullet = null;
  if (state.currentSection !== 'requirements') {
    record(
      state,
      'PRD_SECTION_ORDER',
      line,
      '"###" headings are only valid inside "## Requirements"'
    );
    state.currentRequirement = null;
    state.bodyRejected = true;
    return;
  }
  const entry = parseRequirementHeading(text);
  if (entry === null) {
    record(
      state,
      'PRD_REQUIREMENT_ID_INVALID',
      line,
      `Requirement heading "### ${text.trim()}" must look like "### R1 — <title>"`
    );
    state.currentRequirement = null;
    state.bodyRejected = true;
    return;
  }
  const block: RequirementBlock = { id: entry.id, title: entry.title, line, bullets: [] };
  state.requirementBlocks.push(block);
  state.currentRequirement = block;
  state.bodyRejected = false;
}

function reportMisplacedContent(state: PrdState, line: number): void {
  if (state.orphanReported) return;
  state.orphanReported = true;
  if (state.currentSection === 'requirements') {
    record(
      state,
      'PRD_SECTION_ORDER',
      line,
      'Content under "## Requirements" must sit inside a "### Rn — <title>" block'
    );
    return;
  }
  if (state.currentSection === null) {
    record(state, 'PRD_SECTION_ORDER', line, 'Content appears outside any recognised PRD section');
    return;
  }
  record(
    state,
    'PRD_SECTION_ORDER',
    line,
    `Content under "## ${PRD_SECTION_NAMES[state.currentSection]}" must sit inside a "- " bullet`
  );
}

/** The bullet list of a list section, created on first use. */
function sectionBulletList(state: PrdState, name: PrdSectionName): Bullet[] {
  const existing = state.sectionBullets.get(name) ?? [];
  state.sectionBullets.set(name, existing);
  return existing;
}

/** The list the next bullet belongs to, or null when bullets are not allowed here. */
function requirementBullets(state: PrdState): Bullet[] | null {
  return state.currentRequirement ? state.currentRequirement.bullets : null;
}

function currentBulletList(state: PrdState): Bullet[] | null {
  if (state.bodyRejected || state.currentSection === null) return null;
  return state.currentSection === 'requirements'
    ? requirementBullets(state)
    : sectionBulletList(state, state.currentSection);
}

function handleBulletLine(state: PrdState, raw: string, line: number): void {
  const list = currentBulletList(state);
  if (list === null) {
    if (state.bodyRejected) return;
    reportMisplacedContent(state, line);
    return;
  }
  const bullet: Bullet = { text: raw.slice(2), line };
  list.push(bullet);
  state.currentBullet = bullet;
}

function handleContentLine(state: PrdState, raw: string, line: number): void {
  if (state.bodyRejected) return;
  if (state.currentBullet !== null) {
    state.currentBullet.text += `\n${raw}`;
    return;
  }
  reportMisplacedContent(state, line);
}

/** Column-one headings after the title: `###` requirements, `##` sections, and rejected extra H1s. */
function handleColumnOneHeading(state: PrdState, trimmed: string, line: number): boolean {
  if (trimmed.startsWith(PRD_REQUIREMENT_HEADING_PREFIX)) {
    handleRequirementHeading(state, trimmed.slice(PRD_REQUIREMENT_HEADING_PREFIX.length), line);
    return true;
  }
  if (trimmed.startsWith(SECTION_PREFIX)) {
    handleSectionHeading(state, trimmed.slice(SECTION_PREFIX.length), line);
    return true;
  }
  if (trimmed.startsWith(TITLE_PREFIX)) {
    record(state, 'PRD_SECTION_ORDER', line, 'Only one H1 (the PRD title) is allowed');
    return true;
  }
  return false;
}

/** Any non-heading line: a bullet opens a new item, anything else continues or is misplaced. */
function handleBodyLine(state: PrdState, raw: string, line: number): void {
  if (raw.startsWith('- ')) {
    handleBulletLine(state, raw, line);
    return;
  }
  handleContentLine(state, raw, line);
}

function handleStructuredLine(state: PrdState, raw: string, trimmed: string, line: number): void {
  if (startsInColumnOne(raw) && handleColumnOneHeading(state, trimmed, line)) return;
  handleBodyLine(state, raw, line);
}

function scanLine(state: PrdState, fence: FenceState, raw: string, line: number): void {
  const trimmed = raw.trim();

  if (isFenceLine(fence, trimmed, line)) {
    handleContentLine(state, raw, line);
    return;
  }
  // A blank line ends the open bullet. It is checked before the title so a leading blank
  // line does not consume the H1 title slot.
  if (trimmed.length === 0) {
    state.currentBullet = null;
    return;
  }
  if (consumeTitleLine(state, trimmed, line)) return;
  handleStructuredLine(state, raw, trimmed, line);
}

function scanDocument(lines: string[], state: PrdState): void {
  const fence: FenceState = { inFence: false, fenceChar: null, fenceLength: 0, openedAt: 0 };
  for (let index = 0; index < lines.length; index++) {
    scanLine(state, fence, lines[index], index + 1);
  }
  if (fence.inFence) {
    record(
      state,
      'PRD_FENCE_UNCLOSED',
      fence.openedAt,
      `Code fence opened on line ${fence.openedAt} is never closed`
    );
  }
}

/** Line of the first present section after `name`, used to anchor "missing" errors. */
function missingSectionLine(state: PrdState, name: PrdSectionName, fallback: number): number {
  const rank = PRD_SECTION_ORDER.indexOf(name);
  for (let next = rank + 1; next < PRD_SECTION_ORDER.length; next++) {
    const line = state.sectionHeadings.get(PRD_SECTION_ORDER[next]);
    if (line !== undefined) return line;
  }
  return fallback;
}

function validateMissingSections(state: PrdState, lastLineNumber: number): void {
  for (const name of PRD_REQUIRED_SECTIONS) {
    if (state.sectionHeadings.has(name)) continue;
    record(
      state,
      'PRD_SECTION_MISSING',
      missingSectionLine(state, name, lastLineNumber),
      `Missing required section "## ${PRD_SECTION_NAMES[name]}"`
    );
  }
}

function finaliseBullets(bullets: Bullet[]): Bullet[] {
  return bullets
    .map((bullet) => ({ ...bullet, text: trimItem(bullet.text) }))
    .filter((bullet) => bullet.text.trim().length > 0);
}

function finaliseStateBullets(state: PrdState): void {
  for (const [name, bullets] of state.sectionBullets) {
    state.sectionBullets.set(name, finaliseBullets(bullets));
  }
  for (const block of state.requirementBlocks) {
    block.bullets = finaliseBullets(block.bullets);
  }
}

function recordEmptyDocumentError(state: PrdState): void {
  if (state.firstContentSeen) return;
  record(state, 'PRD_TITLE_MISSING', 1, 'The PRD title must be an H1 on the first line');
}

/** The no-UI token belongs only to `## UI and UX review`, and only as the sole item. */
function checkNoUiToken(
  state: PrdState,
  name: PrdListSectionName,
  bullets: Bullet[],
  label: string
): void {
  const noUi = bullets.find((bullet) => isNoUiToken(bullet.text));
  if (noUi === undefined) return;
  if (name !== 'uiux') {
    record(
      state,
      'PRD_SECTION_EMPTY',
      noUi.line,
      `"${PRD_NO_UI_TOKEN}" is not allowed in ${label}`
    );
  } else if (bullets.length > 1) {
    record(
      state,
      'PRD_SECTION_ORDER',
      noUi.line,
      `"${PRD_NO_UI_TOKEN}" must be the only item in ${label}`
    );
  }
}

/** The none token is allowed only in some sections, and only as the sole item. */
function checkNoneToken(
  state: PrdState,
  name: PrdListSectionName,
  bullets: Bullet[],
  line: number,
  label: string
): void {
  if (!PRD_NONE_ALLOWED_SECTIONS.includes(name)) {
    record(state, 'PRD_SECTION_EMPTY', line, `"${PRD_NONE_TOKEN}" is not allowed in ${label}`);
  } else if (bullets.length > 1) {
    record(
      state,
      'PRD_SECTION_ORDER',
      line,
      `"${PRD_NONE_TOKEN}" must be the only item in ${label}`
    );
  }
}

/** Apply the `None observed.` and no-UI policies to one section's bullets. */
function readListItems(state: PrdState, name: PrdListSectionName, bullets: Bullet[]): string[] {
  const label = `"## ${PRD_SECTION_NAMES[name]}"`;
  checkNoUiToken(state, name, bullets, label);
  const none = bullets.find((bullet) => isNoneToken(bullet.text));
  if (none !== undefined) checkNoneToken(state, name, bullets, none.line, label);
  // Tokens are policy markers, not content: the none token never reaches the result.
  return bullets.filter((bullet) => !isNoneToken(bullet.text)).map((bullet) => bullet.text);
}

function readListSection(state: PrdState, name: PrdListSectionName): string[] {
  const heading = state.sectionHeadings.get(name);
  if (heading === undefined) return [];
  const bullets = state.sectionBullets.get(name) ?? [];
  if (bullets.length === 0) {
    record(
      state,
      'PRD_SECTION_EMPTY',
      heading,
      `The "## ${PRD_SECTION_NAMES[name]}" section must not be empty`
    );
    return [];
  }
  return readListItems(state, name, bullets);
}

function buildSections(state: PrdState): Record<PrdListSectionName, string[]> {
  const sections = {} as Record<PrdListSectionName, string[]>;
  for (const name of PRD_SECTION_ORDER) {
    if (name === 'requirements') continue;
    sections[name] = readListSection(state, name);
  }
  return sections;
}

function readRequirements(state: PrdState): ParsedPrdRequirement[] {
  const heading = state.sectionHeadings.get('requirements');
  if (heading !== undefined && state.requirementBlocks.length === 0) {
    record(
      state,
      'PRD_REQUIREMENT_LIST_EMPTY',
      heading,
      'The "## Requirements" section must declare at least one "### Rn — <title>" block'
    );
  }
  state.requirementBlocks.forEach((block, index) => {
    const expectedId = `R${index + 1}`;
    if (block.id !== expectedId) {
      record(
        state,
        'PRD_REQUIREMENT_ID_INVALID',
        block.line,
        `Requirement ids must be sequential: expected "${expectedId}", got "${block.id}"`
      );
    }
    if (block.bullets.length === 0) {
      record(
        state,
        'PRD_REQUIREMENT_LIST_EMPTY',
        block.line,
        `Requirement "${block.id}" must list at least one "- " bullet`
      );
    }
  });
  return state.requirementBlocks.map((block) => ({
    id: block.id,
    title: block.title,
    bullets: block.bullets.map((bullet) => bullet.text),
  }));
}

/** The single error for input over `PRD_MAX_CHARS`; such input is not scanned. */
function lengthError(markdown: string): PrdParseError {
  // Named constant with shorthand `code`, mirroring `record()`, keeps parser data
  // codes out of the backend ConvexError registry scan.
  const code: PrdParseErrorCode = 'PRD_TOO_LONG';
  return {
    code,
    line: 1,
    message: `PRD must be ${PRD_MAX_CHARS} characters or less (got ${markdown.length})`,
  };
}

export function parsePrd(markdown: string): ParsePrdResult {
  if (markdown.length > PRD_MAX_CHARS) return { ok: false, errors: [lengthError(markdown)] };

  const lines = markdown.split(/\r?\n/);
  const errors: PrdParseError[] = [];
  const state = createState(errors);

  scanDocument(lines, state);
  recordEmptyDocumentError(state);
  finaliseStateBullets(state);
  validateMissingSections(state, lines.length);

  const requirements = readRequirements(state);
  const sections = buildSections(state);

  if (errors.length === 0) {
    return { ok: true, prd: { title: state.title ?? '', requirements, sections } };
  }
  errors.sort((a, b) => (a.line === b.line ? a.code.localeCompare(b.code) : a.line - b.line));
  return { ok: false, errors };
}
