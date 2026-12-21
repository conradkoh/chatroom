import { AGENT_HARNESSES } from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, test } from 'vitest';

import { resolveNativeSpawnPolicy } from './resolve-native-spawn-policy.js';
import { createSpawnPrompt } from '../entities/spawn-prompt.js';

const NATIVE_BOOTSTRAP_PROMPT = createSpawnPrompt(undefined, { nativeBootstrap: true });

describe('resolveNativeSpawnPolicy', () => {
  test.each(AGENT_HARNESSES)(
    'defers the initial turn and returns the native bootstrap prompt for %s',
    (harness) => {
      const policy = resolveNativeSpawnPolicy(harness, 'hello');
      expect(policy.deferInitialTurn).toBe(true);
      expect(policy.prompt).toBe(NATIVE_BOOTSTRAP_PROMPT);
    }
  );

  test('the antigravity-sdk harness is native and defers its initial turn', () => {
    expect(AGENT_HARNESSES).toContain('antigravity-sdk');
    expect(resolveNativeSpawnPolicy('antigravity-sdk', 'hello').deferInitialTurn).toBe(true);
  });

  test('does not defer when no harness is configured and keeps the init message', () => {
    const policy = resolveNativeSpawnPolicy(undefined, 'hello');
    expect(policy.deferInitialTurn).toBe(false);
    expect(policy.prompt).toBe('hello');
  });

  test('replaces a blank init message with the default trigger prompt', () => {
    const policy = resolveNativeSpawnPolicy(undefined, '   ');
    expect(policy.deferInitialTurn).toBe(false);
    expect(policy.prompt).toBe(createSpawnPrompt(undefined));
  });
});
