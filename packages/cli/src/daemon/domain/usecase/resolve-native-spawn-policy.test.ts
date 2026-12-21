import {
  AGENT_HARNESSES,
  type AgentHarness,
} from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, test } from 'vitest';

import { resolveNativeSpawnPolicy } from './resolve-native-spawn-policy.js';

describe('resolveNativeSpawnPolicy', () => {
  test.each(AGENT_HARNESSES)(
    'defers the initial turn and uses native bootstrap for %s',
    (harness) => {
      const policy = resolveNativeSpawnPolicy(harness, 'hello');
      expect(policy.deferInitialTurn).toBe(true);
      expect(policy.prompt).toBeDefined();
    }
  );

  test('the antigravity-sdk harness is native and defers its initial turn', () => {
    expect(AGENT_HARNESSES).toContain('antigravity-sdk');
    expect(resolveNativeSpawnPolicy('antigravity-sdk', 'hello').deferInitialTurn).toBe(true);
  });

  test('does not defer when no harness is configured', () => {
    const policy = resolveNativeSpawnPolicy(undefined as unknown as AgentHarness, 'hello');
    expect(policy.deferInitialTurn).toBe(false);
    expect(policy.prompt).toBeDefined();
  });
});
