/**
 * Drift test: the printed grounding skeleton must always validate, and the
 * validator must reject any structural change to it. Literal expectations, not
 * re-derived from the generator, so a spec rename cannot silently pass.
 */

import { describe, expect, test } from 'vitest';

import { getGroundingRules, getGroundingSkeleton } from './grounding-template';
import { viewGroundingTemplate } from './view-template';
import { GROUNDING_SECTION_NAMES } from '../../../src/domain/grounding/grounding-template-spec';
import { validateGrounding } from '../../../src/domain/grounding/validate-grounding';

const HEADINGS = [
  '## Request',
  '## Relevant files',
  '## Entry points',
  '## Flow',
  '## Prior records',
  '## Not inspected',
] as const;

/** The template is a fill-in form: `<…>` marks every slot. */
function fill(skeleton: string): string {
  return skeleton.replace(/<[^>]*>/g, 'filled');
}

describe('grounding skeleton', () => {
  test('validates once every placeholder is filled', () => {
    expect(validateGrounding(fill(getGroundingSkeleton()))).toEqual({ ok: true });
  });

  test('contains exactly the six spec headings, in order', () => {
    const lines = getGroundingSkeleton().split('\n');
    const headings = lines.filter((line) => line.startsWith('## '));
    expect(headings).toEqual([...HEADINGS]);
  });

  test('shows two quoted user-snippet bullets under Request, each with a source message id', () => {
    const lines = getGroundingSkeleton().split('\n');
    const start = lines.indexOf('## Request');
    const end = lines.indexOf('## Relevant files');
    const body = lines.slice(start + 1, end).filter((line) => line.trim() !== '');

    expect(body).toEqual([
      '- "<quoted words from a user message>" (source: <message id>)',
      '- "<quoted words from another user message>" (source: <message id>)',
    ]);
  });

  test('keeps the mermaid flow block inside the skeleton', () => {
    const filled = fill(getGroundingSkeleton());
    expect(filled).toContain('```mermaid');
    expect(validateGrounding(filled).ok).toBe(true);
  });

  test.each(HEADINGS)('fails with GROUNDING_SECTION_MISSING when %s is removed', (heading) => {
    const withoutSection = getGroundingSkeleton()
      .split('\n')
      .filter((line) => line !== heading)
      .join('\n');

    const result = validateGrounding(fill(withoutSection));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.code)).toContain('GROUNDING_SECTION_MISSING');
    }
  });

  test('fails with GROUNDING_SECTION_ORDER when two headings are swapped', () => {
    const lines = getGroundingSkeleton().split('\n');
    const first = lines.indexOf('## Request');
    const second = lines.indexOf('## Relevant files');
    [lines[first], lines[second]] = [lines[second] as string, lines[first] as string];

    const result = validateGrounding(fill(lines.join('\n')));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.code)).toContain('GROUNDING_SECTION_ORDER');
    }
  });
});

describe('grounding rules', () => {
  const QUOTATION_RULE =
    "- Under Request, write one bullet for each relevant user snippet from any user message in the chatroom. Copy the user's words exactly inside double quotes. Cite the source message id in parentheses. If you do not quote the user's words, restate the request without interpretation.";

  test('states the quotation rule in the rules block', () => {
    expect(getGroundingRules()).toContain(QUOTATION_RULE);
  });

  test('names the Request section from the spec and prints it before Relevant files', () => {
    expect(getGroundingRules()).toContain(`- Under ${GROUNDING_SECTION_NAMES.request},`);

    const skeleton = getGroundingSkeleton();
    const requestHeading = `## ${GROUNDING_SECTION_NAMES.request}`;
    const relevantFilesHeading = `## ${GROUNDING_SECTION_NAMES.relevantFiles}`;

    expect(skeleton.indexOf(requestHeading)).toBeGreaterThanOrEqual(0);
    expect(skeleton.indexOf(requestHeading)).toBeLessThan(skeleton.indexOf(relevantFilesHeading));
  });
});

describe('viewGroundingTemplate', () => {
  test('prints the skeleton, a blank line, then the rules', () => {
    const output = viewGroundingTemplate();

    expect(output.startsWith(getGroundingSkeleton())).toBe(true);
    expect(output.slice(getGroundingSkeleton().length)).toMatch(/^\n\nRules for this document:/);
  });
});
