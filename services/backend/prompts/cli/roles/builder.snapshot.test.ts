import { describe, expect, test } from 'vitest';

import { getBuilderGuidance } from './builder';

const CONVEX_URL = 'http://127.0.0.1:3210';

describe('builder guidance snapshots', () => {
  test.each([
    ['CLI', { nativeIntegration: false }],
    ['native', { nativeIntegration: true }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getBuilderGuidance({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: false,
      convexUrl: CONVEX_URL,
      commandSurface: 'main' as const,
      codeChangesTarget: 'planner',
      questionTarget: 'planner',
      nativeIntegration: params.nativeIntegration,
    });

    expect(guidance).toMatchSnapshot();
  });

  test.each([
    ['CLI', { nativeIntegration: false }],
    ['native', { nativeIntegration: true }],
  ] as const)(
    '%s hands back a test that asserts the opposite behaviour and stops at local gates',
    (_variant, params) => {
      const guidance = getBuilderGuidance({
        role: 'builder',
        teamRoles: ['planner', 'builder'],
        isEntryPoint: false,
        convexUrl: CONVEX_URL,
        commandSurface: 'main' as const,
        codeChangesTarget: 'planner',
        questionTarget: 'planner',
        nativeIntegration: params.nativeIntegration,
      });

      expect(guidance).toContain('stop and hand back naming that test instead of rewriting it');
      expect(guidance).toContain('Waiting on GitHub checks is not part of the pass');
    }
  );
});
