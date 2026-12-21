/**
 * Daemon Handler Effect Tests
 *
 * Tests for the Effect twin of the daemon ping handler: handlePingEffect.
 */

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handlePingEffect } from './ping.js';

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// handlePingEffect
// ---------------------------------------------------------------------------

describe('handlePingEffect', () => {
  it('returns { result: "pong", failed: false } and logs response', async () => {
    const result = await Effect.runPromise(handlePingEffect);
    expect(result.result).toBe('pong');
    expect(result.failed).toBe(false);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('pong'));
  });
});
