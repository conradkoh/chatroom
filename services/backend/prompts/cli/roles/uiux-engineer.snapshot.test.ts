import { describe, expect, test } from 'vitest';

import { getUiuxEngineerGuidance } from './uiux-engineer';

describe('UI/UX engineer guidance snapshots', () => {
  test.each([
    ['CLI planner', { nativeIntegration: false, recipientRole: 'planner', cli: 'chatroom' }],
    ['native planner', { nativeIntegration: true, recipientRole: 'planner', cli: 'chatroom' }],
    ['CLI solo', { nativeIntegration: false, recipientRole: 'solo', cli: 'chatroom' }],
    ['native solo', { nativeIntegration: true, recipientRole: 'solo', cli: 'chatroom' }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getUiuxEngineerGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('states invariants as assertions and gives geometry in numbers', () => {
    const guidance = getUiuxEngineerGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain(
      'Write every invariant as an assertion the reviewer can check against the built surface'
    );
    expect(guidance).toContain('an adjective such as "full-width column" is not a geometry');
    expect(guidance).toContain('Name the surface each breakpoint renders');
    expect(guidance).not.toContain('Also specify responsive breakpoints');
  });
});
