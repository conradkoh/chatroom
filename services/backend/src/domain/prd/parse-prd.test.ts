/**
 * parsePrd — Unit Tests
 *
 * Covers the golden fixture, the happy path, every error code and the limit rule.
 * Tests are written against the pure exported seam `parsePrd`; they never reach
 * into parser internals and never re-derive an expected value from the parser.
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parsePrd, type PrdParseError } from './parse-prd';
import {
  PRD_MAX_CHARS,
  PRD_NONE_TOKEN,
  PRD_NO_UI_TOKEN,
  PRD_SECTION_NAMES,
  type PrdParseErrorCode,
  type PrdSectionName,
} from './prd-template-spec';

interface RequirementSpec {
  id?: string;
  title?: string;
  bullets?: string[];
}
interface PrdSpec {
  title?: string;
  summary?: string[] | null;
  problem?: string[] | null;
  requirements?: RequirementSpec[];
  inScope?: string[] | null;
  outOfScope?: string[] | null;
  consistency?: string[] | null;
  uiux?: string[] | null;
  decisions?: string[] | null;
  openQuestions?: string[] | null;
  /** Replace the canonical section order (for the out-of-order case). */
  order?: PrdSectionName[];
  /** Drop sections (for the missing-section case). */
  omit?: PrdSectionName[];
}

/** `null` renders the none token; `undefined` renders the default bullet. */
function listLines(items: string[] | null | undefined, fallback: string[] | null): string[] {
  const resolved = items === undefined ? fallback : items;
  if (resolved === null) return [`- ${PRD_NONE_TOKEN}`];
  return resolved.map((item) => `- ${item}`);
}

function requirementLines(requirements: RequirementSpec[]): string[] {
  const lines: string[] = [];
  requirements.forEach((requirement, index) => {
    const id = requirement.id ?? `R${index + 1}`;
    const bullets =
      requirement.bullets === undefined
        ? [`- Bullet for ${id}.`]
        : requirement.bullets.map((bullet) => `- ${bullet}`);
    lines.push(
      `### ${id} — ${requirement.title ?? `Requirement ${index + 1}`}`,
      '',
      ...bullets,
      ''
    );
  });
  return lines;
}

function makePrd(spec: PrdSpec = {}): string {
  const body: Record<PrdSectionName, string[]> = {
    summary: listLines(spec.summary, ['Ship the document contract.']),
    problem: listLines(spec.problem, ['Substance lives only in handoff prose.']),
    requirements: requirementLines(spec.requirements ?? [{ title: 'First requirement' }]),
    inScope: listLines(spec.inScope, ['The backend document contract.']),
    outOfScope: listLines(spec.outOfScope, null),
    consistency: listLines(spec.consistency, ['Artifacts keep their version history.']),
    uiux: listLines(spec.uiux, [PRD_NO_UI_TOKEN]),
    decisions: listLines(spec.decisions, null),
    openQuestions: listLines(spec.openQuestions, null),
  };
  const order = spec.order ?? (Object.keys(PRD_SECTION_NAMES) as PrdSectionName[]);
  const lines = [`# ${spec.title ?? 'Test PRD'}`, ''];
  for (const name of order) {
    if (spec.omit?.includes(name)) continue;
    lines.push(`## ${PRD_SECTION_NAMES[name]}`, ...body[name], '');
  }
  return lines.join('\n').trimEnd();
}

/** Line number (1-based) of the first line equal to `needle`. */
function lineOf(document: string, needle: string): number {
  return document.split('\n').indexOf(needle) + 1;
}

/** Line number (1-based) of `needle` inside the section that starts at `heading`. */
function lineInSection(document: string, heading: string, needle: string): number {
  const lines = document.split('\n');
  const start = lines.indexOf(heading);
  for (let index = start + 1; index < lines.length; index++) {
    if (lines[index].startsWith('## ')) break;
    if (lines[index] === needle) return index + 1;
  }
  return -1;
}

/**
 * A parse error as the parser reports it. The code is passed positionally, so the backend
 * ConvexError registry scan never reads it as a backend error code.
 */
function parseError(code: PrdParseErrorCode, line: number, message: string): PrdParseError {
  return { code, line, message };
}

describe('parsePrd', () => {
  it('parses the golden fixture with sequential requirement ids', () => {
    const markdown = readFileSync(new URL('./__fixtures__/prd-v1.md', import.meta.url), 'utf8');
    const result = parsePrd(markdown);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.prd.title).toBe('PRD: typed document contract');
    expect(result.prd.requirements.map((requirement) => requirement.id)).toEqual([
      'R1',
      'R2',
      'R3',
    ]);
    expect(result.prd.requirements[0].bullets).toEqual([
      '`documents.publish` stores the document kind and the author role.',
      "A role outside the kind's author matrix is refused.",
    ]);
    expect(result.prd.sections.outOfScope).toEqual([]);
    expect(result.prd.sections.uiux).toEqual([PRD_NO_UI_TOKEN]);
    expect(result.prd.sections.decisions).toEqual([
      'Documents version in place; plans keep `--supersedes`.',
    ]);
  });

  it('parses the canonical template', () => {
    const result = parsePrd(makePrd());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.prd.sections.openQuestions).toEqual([]);
  });

  it('joins continuation lines into the open bullet', () => {
    const markdown = makePrd({ summary: ['First line.'] }).replace(
      '- First line.',
      '- First line.\n  continued on the next line.'
    );
    const result = parsePrd(markdown);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.prd.sections.summary).toEqual(['First line.\n  continued on the next line.']);
  });

  it('rejects a missing H1 title', () => {
    const result = parsePrd(makePrd().replace('# Test PRD\n\n', ''));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError('PRD_TITLE_MISSING', 1, 'The PRD title must be an H1 on the first line')
    );
  });

  it('rejects a second H1', () => {
    const markdown = `${makePrd()}\n\n# Another title`;
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_ORDER',
        lineOf(markdown, '# Another title'),
        'Only one H1 (the PRD title) is allowed'
      )
    );
  });

  it('reports a missing section at the next present section', () => {
    const markdown = makePrd({ omit: ['inScope'] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_MISSING',
        lineOf(markdown, '## Out of scope'),
        'Missing required section "## In scope"'
      )
    );
  });

  it('reports out-of-order and duplicate section headings', () => {
    const outOfOrder = makePrd({
      order: [
        'summary',
        'requirements',
        'problem',
        'inScope',
        'outOfScope',
        'consistency',
        'uiux',
        'decisions',
        'openQuestions',
      ],
    });
    const outOfOrderResult = parsePrd(outOfOrder);
    expect(outOfOrderResult.ok).toBe(false);
    if (!outOfOrderResult.ok) {
      expect(outOfOrderResult.errors).toContainEqual(
        parseError(
          'PRD_SECTION_ORDER',
          lineOf(outOfOrder, '## Problem statement'),
          'Section heading "## Problem statement" is out of order'
        )
      );
    }

    const duplicated = `${makePrd()}\n\n## Summary\n- Again.`;
    const duplicatedResult = parsePrd(duplicated);
    expect(duplicatedResult.ok).toBe(false);
    if (!duplicatedResult.ok) {
      expect(duplicatedResult.errors).toContainEqual(
        parseError(
          'PRD_SECTION_ORDER',
          duplicated.split('\n').length - 1,
          'Duplicate section heading "## Summary"'
        )
      );
    }
  });

  it('rejects an unrecognised section heading', () => {
    const markdown = `${makePrd()}\n\n## Extra section\n- Something.`;
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_ORDER',
        lineOf(markdown, '## Extra section'),
        'Unrecognised section heading "## Extra section"'
      )
    );
  });

  it('rejects an empty section at its heading line', () => {
    const markdown = makePrd({ summary: [] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_EMPTY',
        lineOf(markdown, '## Summary'),
        'The "## Summary" section must not be empty'
      )
    );
  });

  it('rejects Requirements with no requirement block', () => {
    const markdown = makePrd({ requirements: [] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_REQUIREMENT_LIST_EMPTY',
        lineOf(markdown, '## Requirements'),
        'The "## Requirements" section must declare at least one "### Rn — <title>" block'
      )
    );
  });

  it('rejects a requirement heading whose id is malformed', () => {
    const markdown = makePrd({ requirements: [{ id: 'Q1', title: 'Wrong prefix' }] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_REQUIREMENT_ID_INVALID',
        lineOf(markdown, '### Q1 — Wrong prefix'),
        'Requirement heading "### Q1 — Wrong prefix" must look like "### R1 — <title>"'
      )
    );
  });

  it('rejects requirement ids that are not sequential', () => {
    const markdown = makePrd({
      requirements: [{ title: 'First' }, { title: 'Third' }],
    }).replace('### R2 — Third', '### R3 — Third');
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_REQUIREMENT_ID_INVALID',
        lineOf(markdown, '### R3 — Third'),
        'Requirement ids must be sequential: expected "R2", got "R3"'
      )
    );
  });

  it('rejects a requirement with no bullet', () => {
    const markdown = makePrd({ requirements: [{ title: 'Empty', bullets: [] }] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_REQUIREMENT_LIST_EMPTY',
        lineOf(markdown, '### R1 — Empty'),
        'Requirement "R1" must list at least one "- " bullet'
      )
    );
  });

  it('treats headings inside a fence as content', () => {
    const markdown = [
      '# PRD',
      '',
      '## Summary',
      '- Structure:',
      '  ```markdown',
      '  ## Requirements',
      '  ### R1 — Not a requirement',
      '  ```',
    ].join('\n');
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The fenced headings did not open sections or create a requirement block:
    expect(result.errors).toContainEqual(
      parseError('PRD_SECTION_MISSING', 8, 'Missing required section "## Problem statement"')
    );
    expect(result.errors.some((error) => error.code === 'PRD_REQUIREMENT_ID_INVALID')).toBe(false);
  });

  it('rejects an unclosed fence at its opening line', () => {
    const markdown = '# PRD\n\n## Summary\n- Example:\n  ```\n  never closed';
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError('PRD_FENCE_UNCLOSED', 5, 'Code fence opened on line 5 is never closed')
    );
  });

  it('returns only PRD_TOO_LONG for an over-limit document', () => {
    const result = parsePrd('x'.repeat(PRD_MAX_CHARS + 1));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([
      parseError(
        'PRD_TOO_LONG',
        1,
        `PRD must be ${PRD_MAX_CHARS} characters or less (got ${PRD_MAX_CHARS + 1})`
      ),
    ]);
  });

  it('rejects the none token outside the sections that allow it', () => {
    const markdown = makePrd({ summary: null });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_EMPTY',
        lineOf(markdown, `- ${PRD_NONE_TOKEN}`),
        `"${PRD_NONE_TOKEN}" is not allowed in "## Summary"`
      )
    );
  });

  it('rejects the none token mixed with real items', () => {
    const markdown = makePrd({ decisions: [PRD_NONE_TOKEN, 'A real decision.'] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_ORDER',
        lineInSection(markdown, '## Product decisions made', `- ${PRD_NONE_TOKEN}`),
        `"${PRD_NONE_TOKEN}" must be the only item in "## Product decisions made"`
      )
    );
  });

  it('rejects the no-UI token outside the UI section', () => {
    const markdown = makePrd({ decisions: [PRD_NO_UI_TOKEN] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_EMPTY',
        lineInSection(markdown, '## Product decisions made', `- ${PRD_NO_UI_TOKEN}`),
        `"${PRD_NO_UI_TOKEN}" is not allowed in "## Product decisions made"`
      )
    );
  });

  it('rejects the no-UI token mixed with other UI items', () => {
    const markdown = makePrd({ uiux: [PRD_NO_UI_TOKEN, 'A real UI finding.'] });
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError(
        'PRD_SECTION_ORDER',
        lineOf(markdown, `- ${PRD_NO_UI_TOKEN}`),
        `"${PRD_NO_UI_TOKEN}" must be the only item in "## UI and UX review"`
      )
    );
  });

  it('rejects prose that is not inside a bullet', () => {
    const markdown = '# PRD\n\n## Summary\n\nA loose paragraph.\n';
    const result = parsePrd(markdown);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual(
      parseError('PRD_SECTION_ORDER', 5, 'Content under "## Summary" must sit inside a "- " bullet')
    );
  });

  it('sorts every error by line then code', () => {
    const result = parsePrd('# PRD\n\n## Summary\n\nLoose.\n');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const sorted = [...result.errors].sort((a, b) =>
      a.line === b.line ? a.code.localeCompare(b.code) : a.line - b.line
    );
    expect(result.errors).toEqual(sorted);
  });
});
