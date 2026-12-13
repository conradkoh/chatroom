import { parseSeverityBullet, type HandoffSeverity } from './handoffSeverity';

export interface UserReplyItem {
  severity: HandoffSeverity | null;
  text: string;
}

export interface UserReplySection {
  /** Non-list lines, kept so a malformed section never loses text. */
  prose: string | null;
  items: UserReplyItem[];
}

export interface UserReplyParseResult {
  outcome: string | null;
  decisions: UserReplySection;
  risks: UserReplySection;
  citations: string[];
}

type SectionBucket = 'decisions' | 'risks';

interface ReplyLine {
  text: string;
  /** True for a fence line and every line inside a fenced block. */
  inCode: boolean;
}

interface SplitSections {
  outcome: ReplyLine[];
  decisions: ReplyLine[];
  risks: ReplyLine[];
}

interface SplitState {
  bucket: SectionBucket | null;
  inCode: boolean;
}

const H2_RE = /^##\s+(.+?)\s*$/;
const LIST_RE = /^\s*[-*]\s+/;
const CITATION_RE = /^Full report:\s*(\S+)@(\d+)\s*$/;
const FENCE_RE = /^(```|~~~)/;

const SEVERITY_RANK: Record<HandoffSeverity | 'none', number> = {
  high: 0,
  medium: 1,
  low: 2,
  none: 3,
};

function sectionHeadingBucket(line: string): SectionBucket | null {
  const match = H2_RE.exec(line.trim());
  if (!match) return null;
  const heading = match[1]?.toLowerCase();
  if (heading === 'decisions') return 'decisions';
  if (heading === 'risks') return 'risks';
  return null;
}

function sectionLines(sections: SplitSections, bucket: SectionBucket | null): ReplyLine[] {
  return bucket ? sections[bucket] : sections.outcome;
}

/** Applies one line to the split state and appends it to the active bucket. */
function stepLine(state: SplitState, sections: SplitSections, text: string): void {
  if (FENCE_RE.test(text.trim())) {
    state.inCode = !state.inCode;
    sectionLines(sections, state.bucket).push({ text, inCode: true });
    return;
  }
  const heading = state.inCode ? null : sectionHeadingBucket(text);
  if (heading) {
    state.bucket = heading;
    return;
  }
  sectionLines(sections, state.bucket).push({ text, inCode: state.inCode });
}

function splitSections(content: string): SplitSections {
  const sections: SplitSections = { outcome: [], decisions: [], risks: [] };
  const state: SplitState = { bucket: null, inCode: false };
  for (const text of content.split('\n')) {
    stepLine(state, sections, text);
  }
  return sections;
}

function takeCitations(lines: ReplyLine[]): { lines: ReplyLine[]; citations: string[] } {
  const citations: string[] = [];
  const kept = lines.filter((line) => {
    if (line.inCode) return true;
    const citation = CITATION_RE.exec(line.text.trim());
    if (!citation) return true;
    citations.push(`Full report: ${citation[1]}@${citation[2]}`);
    return false;
  });
  return { lines: kept, citations };
}

function sortItems(items: UserReplyItem[]): UserReplyItem[] {
  return [...items].sort(
    (left, right) =>
      SEVERITY_RANK[left.severity ?? 'none'] - SEVERITY_RANK[right.severity ?? 'none']
  );
}

function toSection(lines: ReplyLine[]): UserReplySection {
  const prose = lines
    .filter((line) => line.inCode || !LIST_RE.test(line.text))
    .map((line) => line.text)
    .filter((text) => text.trim() !== '');
  const proseText = prose.join('\n').trim();
  const items = lines
    .filter((line) => !line.inCode && LIST_RE.test(line.text))
    .map((line) => parseSeverityBullet(line.text))
    .filter((item) => item.text !== '');
  return { prose: proseText === '' ? null : proseText, items: sortItems(items) };
}

function toOutcome(lines: ReplyLine[]): string | null {
  const outcome = lines
    .map((line) => line.text)
    .join('\n')
    .trim();
  return outcome === '' ? null : outcome;
}

/**
 * Splits a user reply into the outcome, the optional Decisions and Risks
 * sections, and the report citation lines. The parser is synchronous and total:
 * malformed content degrades to prose instead of throwing.
 */
export function parseUserReply(content: string): UserReplyParseResult {
  const sections = splitSections(content);
  const outcome = takeCitations(sections.outcome);
  const decisions = takeCitations(sections.decisions);
  const risks = takeCitations(sections.risks);

  return {
    outcome: toOutcome(outcome.lines),
    decisions: toSection(decisions.lines),
    risks: toSection(risks.lines),
    citations: [...outcome.citations, ...decisions.citations, ...risks.citations],
  };
}

/** True when a section has a bullet or prose to render. */
export function hasUserReplySection(section: UserReplySection): boolean {
  return section.items.length > 0 || Boolean(section.prose?.trim());
}
