import { describe, expect, test } from 'vitest';

import { getEntryPointToReviewerHandoffTemplate } from './reviewer-handoff-templates';
import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';

/** Every pair in either team shape whose sender or recipient is the reviewer. */
const reviewerPairs = [
  ...listHandoffTemplatePairs('duo'),
  ...listHandoffTemplatePairs('solo'),
  ...listHandoffTemplatePairs('trio'),
].filter((pair) => pair.fromRole === 'reviewer' || pair.toRole === 'reviewer');

function renderPair(pair: HandoffTemplatePair): string {
  const template = renderHandoffTemplate(pair);
  if (!template) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return template;
}

const reportHeadings = ['## Summary', '## Review scope', '## Issues', '## Not reviewed'];

describe('reviewer handoff template snapshots', () => {
  test.each(reviewerPairs)('$teamId $fromRole → $toRole renders the complete contract', (pair) => {
    expect(renderPair(pair)).toMatchSnapshot();
  });

  test('planner delegation states the review target, focus, and report-only scope', () => {
    const template = renderPair({ teamId: 'duo', fromRole: 'planner', toRole: 'reviewer' });

    expect(template).toContain('commit range, branch, pull request, or file list');
    expect(template).toContain('review focus');
    expect(template).toContain('#### When to request a review');
    expect(template).toContain('Common cases:');
    expect(template).toContain('a builder slice has just completed');
    expect(template).not.toContain('the builder already verified with a test or command');
    expect(template).toContain('the user asks for a code review');
    expect(template).not.toContain('Skip a review only for an edit of a few lines in one file');
    expect(template).toContain('report only');
    expect(template).toContain('do not edit files');
    expect(template).toContain('next-role="reviewer"');
  });

  test('reviewer report uses the required sections in order and ends with a handoff', () => {
    const template = renderPair({ teamId: 'duo', fromRole: 'reviewer', toRole: 'planner' });
    const positions = reportHeadings.map((heading) => template.indexOf(`\n${heading}\n`));

    for (const position of positions) expect(position).toBeGreaterThan(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(template.trimEnd().endsWith('```')).toBe(true);
    expect(template).toContain('next-role="planner"');
  });

  test('reviewer report template encodes the good-review criteria and endpoint auth audit', () => {
    const template = renderPair({ teamId: 'duo', fromRole: 'reviewer', toRole: 'planner' });

    expect(template).toContain('Audit authentication and authorization for every backend endpoint');
    expect(template).toContain('**Authorization:**');
    expect(template).toContain('`defect` axis');
    expect(template).toContain('`blocker` when it exposes or changes another user');
    expect(template).toContain('What a good review covers:');
    expect(template).toContain('Calibrate severity.');
    expect(template).toContain(
      'the pass/fail result for each of `standards`, `spec`, and `defect`'
    );
    expect(template).toContain(
      'list every in-scope endpoint you did not read under `## Not reviewed`'
    );
  });

  test('reviewer report labels severities and cites file and line', () => {
    const template = renderPair({ teamId: 'duo', fromRole: 'reviewer', toRole: 'planner' });

    expect(template).toContain('`blocker`');
    expect(template).toContain('`major`');
    expect(template).toContain('`minor`');
    expect(template).toContain('`nit`');
    expect(template).toContain('file:line');
    expect(template).toContain('`None observed.`');
    expect(template).toContain('`None.`');
    expect(template).toContain('do not edit files');
    expect(template).toContain('do not edit files, implement fixes');
  });

  test('the solo request names the solo change, not a builder', () => {
    const template = renderPair({ teamId: 'solo', fromRole: 'solo', toRole: 'reviewer' });

    expect(template).toContain('your change has just completed and is about to be delivered');
    expect(template).not.toContain('that you already verified with a test or command');
    expect(template).not.toContain('builder slice');
    expect(template).not.toContain('the builder already verified');
    expect(template).toContain('next-role="reviewer"');
  });

  test('an explicit work-role label replaces the builder slice phrase', () => {
    const template = getEntryPointToReviewerHandoffTemplate(
      { fromRole: 'coordinator', toRole: 'reviewer', teamId: 'trio-v2' },
      { implementationRoleLabel: '`prime` or `refine`' }
    );

    expect(template).toContain(
      'a `prime` or `refine` change has just completed and is about to be delivered'
    );
    expect(template).not.toContain('already verified with a test or command');
    expect(template).not.toContain('builder slice');
    expect(template).not.toContain('the builder already verified');
    expect(template).toContain('#### When to request a review');
    expect(template).toContain('next-role="reviewer"');
  });
});
