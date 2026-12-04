import { describe, expect, test } from 'vitest';

import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';

/** Every pair in either team shape whose sender or recipient is the architect. */
const architectPairs = [
  ...listHandoffTemplatePairs('duo'),
  ...listHandoffTemplatePairs('solo'),
  ...listHandoffTemplatePairs('trio'),
].filter((pair) => pair.fromRole === 'architect' || pair.toRole === 'architect');

function renderPair(pair: HandoffTemplatePair): string {
  const template = renderHandoffTemplate(pair);
  if (!template) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return template;
}

/** The whole-line body of a `## ` section, from its heading line to the next `## ` heading. */
function wholeLineSection(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`missing heading line: ${heading}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

/** The published design precedes the short handoff, which begins at this intro line. */
const SHORT_HANDOFF_INTRO = 'The handoff body — this is the whole message.';

describe('architect handoff template snapshots', () => {
  test.each(architectPairs)('$teamId $fromRole → $toRole renders the complete contract', (pair) => {
    expect(renderPair(pair)).toMatchSnapshot();
  });
});

describe('architect handoff template — escalation contract', () => {
  const architectToEntryPointPairs = architectPairs.filter((pair) => pair.fromRole === 'architect');

  test.each(architectToEntryPointPairs)(
    '$teamId architect → $toRole keeps the design sections in order',
    (pair) => {
      const template = renderPair(pair);
      const headings = [
        '## Summary',
        '## Task classification and recommendation',
        '## Smallest viable change',
        '## Scope/risk trade-off',
        '## Goal',
        '## Reproduction path',
        '## Key Knowledge for High Quality Bar',
        '## Force Multipliers',
        '## Contract propagation',
        '## Files to implement (exhaustive, file-level)',
        `## Shared contracts (${pair.toRole}-owned)`,
        '## Requirements (acceptance criteria)',
        '## Verification environment',
        '## What to avoid',
        '## Skills to activate',
        '## Out of scope',
        '## Escalation items for the user',
      ];
      // Match section headings as whole lines: section bodies may reference another heading name inline.
      const headingLines = template.split('\n').filter((line) => line.startsWith('## '));

      let previousIndex = -1;
      for (const heading of headings) {
        const index = headingLines.indexOf(heading);
        expect(index, heading).toBeGreaterThan(-1);
        expect(index, heading).toBeGreaterThan(previousIndex);
        previousIndex = index;
      }
    }
  );

  test.each(architectToEntryPointPairs)(
    '$teamId architect → $toRole leaves scope/risk to the entry point and escalates to the user by criteria',
    (pair) => {
      const template = renderPair(pair);
      const publishedDesign = template.slice(0, template.indexOf(SHORT_HANDOFF_INTRO));
      const scopeRisk = wholeLineSection(publishedDesign, '## Scope/risk trade-off');
      const escalation = wholeLineSection(publishedDesign, '## Escalation items for the user');

      expect(scopeRisk).toContain('Ask the entry point to decide which risk to accept.');
      expect(scopeRisk).toContain(
        'Write exactly `None observed.` when there is no material trade-off'
      );
      expect(escalation).toContain('list only user-owned escalations from the architect guidance');
      expect(escalation).toContain('Write exactly `None observed.` when none qualify');
      expect(escalation).not.toContain('Ask the entry point to decide which risk to accept');
    }
  );
});
