import { describe, expect, test } from 'vitest';

import { getReviewerGuidance } from './reviewer';

describe('reviewer guidance snapshots', () => {
  test.each([
    ['CLI planner', { nativeIntegration: false, recipientRole: 'planner', cli: 'chatroom' }],
    ['native planner', { nativeIntegration: true, recipientRole: 'planner', cli: 'chatroom' }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getReviewerGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('is advisory and hands off to the concrete recipient', () => {
    const guidance = getReviewerGuidance({
      nativeIntegration: false,
      recipientRole: 'Planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('advisory only');
    expect(guidance).toContain('you do not implement fixes or act as the builder');
    expect(guidance).toContain('--role="reviewer" --next-role="planner"');
    expect(guidance).not.toContain('{ENTRY_POINT_ROLE}');
    expect(guidance).not.toContain('{SESSION_CONTINUITY}');
  });

  test('audits authentication and authorization for backend endpoints', () => {
    const guidance = getReviewerGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('Audit authentication and authorization for every backend endpoint');
    expect(guidance).toContain('**Authorization:**');
    expect(guidance).toContain('`defect` axis issue');
  });

  test('assesses readability and comment quality in every review', () => {
    const guidance = getReviewerGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('Assess readability and comment quality in every review');
    expect(guidance).toContain('`standards` axis');
    expect(guidance).toContain('regardless of the stated focus');
  });
});
