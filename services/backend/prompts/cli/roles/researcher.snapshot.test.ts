import { describe, expect, test } from 'vitest';

import { getResearcherGuidance } from './researcher';

describe('researcher guidance snapshots', () => {
  test.each([
    ['CLI planner', { nativeIntegration: false, recipientRole: 'planner', cli: 'chatroom' }],
    ['native planner', { nativeIntegration: true, recipientRole: 'planner', cli: 'chatroom' }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getResearcherGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('is advisory and hands off to the concrete recipient', () => {
    const guidance = getResearcherGuidance({
      nativeIntegration: false,
      recipientRole: 'Planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('advisory only');
    expect(guidance).toContain('you do not implement code or act as the builder');
    expect(guidance).toContain('--role="researcher" --next-role="planner"');
    expect(guidance).not.toContain('{ENTRY_POINT_ROLE}');
    expect(guidance).not.toContain('{SESSION_CONTINUITY}');
  });
});
