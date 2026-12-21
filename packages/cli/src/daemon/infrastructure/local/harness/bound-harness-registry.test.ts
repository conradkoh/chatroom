import { describe, expect, it } from 'vitest';

import {
  createChunkExtractor,
  isNativeDirectHarnessName,
  NATIVE_DIRECT_HARNESS_NAMES,
  startBoundHarness,
} from './bound-harness-registry.js';
import { makeHarnessKey, parseHarnessKey } from './harness-key.js';

describe('harness registry', () => {
  it('lists all native direct harness names', () => {
    expect(NATIVE_DIRECT_HARNESS_NAMES).toEqual([
      'opencode-sdk',
      'cursor-sdk',
      'pi-sdk',
      'claude-sdk',
      'deepseek-sdk',
    ]);
  });

  it('isNativeDirectHarnessName validates known names', () => {
    expect(isNativeDirectHarnessName('cursor-sdk')).toBe(true);
    expect(isNativeDirectHarnessName('claude-sdk')).toBe(true);
    expect(isNativeDirectHarnessName('deepseek-sdk')).toBe(true);
    expect(isNativeDirectHarnessName('codex-sdk')).toBe(false);
  });

  it('creates a chunk extractor for deepseek-sdk', () => {
    const extractor = createChunkExtractor('deepseek-sdk');
    expect(typeof extractor).toBe('function');
    expect(
      extractor({
        type: 'message.part.delta',
        payload: { messageID: 'm1', delta: 'hi', partType: 'text' },
        timestamp: 1,
      })
    ).toEqual({ content: 'hi', messageId: 'm1', partType: 'text' });
  });

  it('routes startBoundHarness deepseek-sdk to the DeepSeek install guard', async () => {
    const originalPath = process.env.PATH ?? '';
    process.env.PATH = '/usr/bin:/bin';
    try {
      await expect(
        startBoundHarness({
          harnessName: 'deepseek-sdk',
          workingDir: '/tmp',
          workspaceId: 'ws-1',
          resolvedConvexUrl: 'http://127.0.0.1:3210',
        })
      ).rejects.toThrow(/deepseek-sdk unavailable/);
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

describe('harness-key', () => {
  it('round-trips workspace and harness name', () => {
    const key = makeHarnessKey('ws1', 'pi-sdk');
    expect(parseHarnessKey(key)).toEqual({ workspaceId: 'ws1', harnessName: 'pi-sdk' });
  });
});
