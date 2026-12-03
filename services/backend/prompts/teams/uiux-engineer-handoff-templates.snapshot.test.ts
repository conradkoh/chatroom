import { describe, expect, test } from 'vitest';

import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';

/** Every pair in either team shape whose sender or recipient is the UI/UX engineer. */
const uiuxEngineerPairs = [
  ...listHandoffTemplatePairs('duo'),
  ...listHandoffTemplatePairs('solo'),
  ...listHandoffTemplatePairs('trio'),
].filter((pair) => pair.fromRole === 'uiux-engineer' || pair.toRole === 'uiux-engineer');

function renderPair(pair: HandoffTemplatePair): string {
  const template = renderHandoffTemplate(pair);
  if (!template) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return template;
}

describe('UI/UX engineer handoff template snapshots', () => {
  const returnTemplates = [
    renderPair({ teamId: 'duo', fromRole: 'uiux-engineer', toRole: 'planner' }),
    renderPair({ teamId: 'solo', fromRole: 'uiux-engineer', toRole: 'solo' }),
  ];

  /** Every pair rendered *by* the UI/UX engineer — its published design body. */
  const publishedDesignPairs = uiuxEngineerPairs.filter(
    (pair) => pair.fromRole === 'uiux-engineer'
  );

  test.each(uiuxEngineerPairs)(
    '$teamId $fromRole → $toRole renders the complete contract',
    (pair) => {
      expect(renderPair(pair)).toMatchSnapshot();
    }
  );

  test.each(returnTemplates)('makes accessibility implementation opt-in', (template) => {
    expect(template).toContain(
      'Do not propose or require web accessibility implementation work unless the user explicitly requests it.'
    );
    expect(template).not.toMatch(
      /accessibility test|accessible semantics|keyboard shortcuts|focus order/i
    );
  });

  test.each(publishedDesignPairs)(
    '$teamId publishes a design that states a surface, a space budget, structure, and reach',
    (pair) => {
      const template = renderPair(pair);

      for (const line of ['- Surface:', '- Space budget:', '- Structure:', '- Reach:']) {
        expect(
          template,
          `${pair.teamId} ${pair.fromRole} → ${pair.toRole} is missing ${line}`
        ).toContain(line);
      }
      expect(template).toContain('- States:');
      expect(template).toContain('- Responsive:');
      // The five screen rules are gated on drawing a screen, so a non-visual design does not
      // appear to leave them unmet.
      expect(template).toContain('The next five bullets apply only to the screens you draw');
      expect(template).toContain(
        'Give the same numbers for any larger breakpoint whose chrome differs'
      );
      expect(template).toContain('position, width, height, and whether it is inset or flush');
      expect(template).toContain('minimum and maximum height in numbers');
      expect(template).toContain('so the reviewer can measure the built surface against it');
      expect(template).toContain(
        'publish a revised `ux-design` document with `chatroom document revise`'
      );
      expect(template).toContain('and do not restate the change as prose in a handoff message');
    }
  );
});
