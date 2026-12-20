/**
 * Harness capabilities — unit tests
 */

import { describe, expect, test } from 'vitest';

import { AGENT_HARNESSES } from '../agent';
import { HARNESS_WIRE_EVENT_KINDS, wireEventToLifecycle } from './lifecycle-events';
import { getHarnessCapabilities, isNativeHarness } from './types';

describe('AGENT_HARNESSES', () => {
  test('is exactly the seven SDK harnesses', () => {
    expect([...AGENT_HARNESSES].sort()).toEqual([
      'antigravity-sdk',
      'claude-sdk',
      'codex-sdk',
      'cursor-sdk',
      'deepseek-sdk',
      'opencode-sdk',
      'pi-sdk',
    ]);
  });
});

describe('getHarnessCapabilities', () => {
  test('every AgentHarness has a capabilities entry', () => {
    for (const harness of AGENT_HARNESSES) {
      expect(getHarnessCapabilities(harness)).toBeDefined();
    }
  });

  test('every declared wire event is a catalogued kind', () => {
    for (const harness of AGENT_HARNESSES) {
      for (const kind of getHarnessCapabilities(harness).wireEvents) {
        expect(HARNESS_WIRE_EVENT_KINDS).toContain(kind);
      }
    }
  });

  test('antigravity-sdk declares the native lifecycle and its sidecar wire family', () => {
    expect(getHarnessCapabilities('antigravity-sdk')).toEqual({
      lifecycle: { turnCompleted: true, outputActivity: true, processExited: true },
      wireEvents: ['sdk.antigravity.event'],
    });
  });

  test('sdk.antigravity.event has no generic lifecycle mapping', () => {
    // The sidecar's terminal turn message is converted by the CLI stream adapter (package 3),
    // not by this table — heterogeneous SDK event families stay unmapped here.
    expect(wireEventToLifecycle('sdk.antigravity.event')).toBeUndefined();
  });

  test('deepseek-sdk declares the native lifecycle and its session event family', () => {
    expect(getHarnessCapabilities('deepseek-sdk')).toEqual({
      lifecycle: { turnCompleted: true, outputActivity: true, processExited: true },
      wireEvents: ['sdk.deepseek.event'],
    });
  });

  test('sdk.deepseek.event has no generic lifecycle mapping', () => {
    // The direct adapter turns DeepSeek turn/end plus session.status into session.idle.
    expect(wireEventToLifecycle('sdk.deepseek.event')).toBeUndefined();
  });
});

describe('isNativeHarness', () => {
  test('returns true for every AgentHarness', () => {
    for (const harness of AGENT_HARNESSES) {
      expect(isNativeHarness(harness)).toBe(true);
    }
  });

  test('returns false for undefined, null, and unknown names', () => {
    expect(isNativeHarness(undefined)).toBe(false);
    expect(isNativeHarness(null)).toBe(false);
    expect(isNativeHarness('legacy-harness')).toBe(false);
  });
});
