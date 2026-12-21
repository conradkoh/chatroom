/**
 * Tests for the harness service registry init.
 *
 * Verifies that all expected harnesses (including opencode-sdk) are registered
 * after `initHarnessRegistry()` runs. Guards against the registry getting out
 * of sync with new harness additions.
 */

import { describe, expect, it } from 'vitest';

import { initHarnessRegistry, getHarness, getAllHarnesses } from './index.js';

describe('initHarnessRegistry', () => {
  it('registers the opencode-sdk harness', () => {
    initHarnessRegistry();
    const service = getHarness('opencode-sdk');
    expect(service).toBeDefined();
    expect(service?.id).toBe('opencode-sdk');
    expect(service?.displayName).toBe('OpenCode (SDK)');
  });

  it('registers the claude-sdk harness with correct display name', () => {
    initHarnessRegistry();
    const service = getHarness('claude-sdk');
    expect(service).toBeDefined();
    expect(service?.id).toBe('claude-sdk');
    expect(service?.displayName).toBe('Claude (SDK)');
  });

  it('registers the codex-sdk harness with correct display name', () => {
    initHarnessRegistry();
    const service = getHarness('codex-sdk');
    expect(service).toBeDefined();
    expect(service?.id).toBe('codex-sdk');
    expect(service?.displayName).toBe('Codex (SDK)');
  });

  it('registers the antigravity-sdk harness with correct display name', () => {
    initHarnessRegistry();
    const service = getHarness('antigravity-sdk');
    expect(service).toBeDefined();
    expect(service?.id).toBe('antigravity-sdk');
    expect(service?.displayName).toBe('Antigravity (SDK)');
  });

  it('registers the deepseek-sdk harness with correct display name', () => {
    initHarnessRegistry();
    const service = getHarness('deepseek-sdk');
    expect(service).toBeDefined();
    expect(service?.id).toBe('deepseek-sdk');
    expect(service?.displayName).toBe('DeepSeek (SDK)');
  });

  it('registers all expected harnesses', () => {
    initHarnessRegistry();
    const ids = getAllHarnesses()
      .map((s) => s.id)
      .sort();
    expect(ids).toEqual(
      [
        'antigravity-sdk',
        'claude-sdk',
        'codex-sdk',
        'cursor-sdk',
        'deepseek-sdk',
        'opencode-sdk',
        'pi-sdk',
      ].sort()
    );
  });
});
