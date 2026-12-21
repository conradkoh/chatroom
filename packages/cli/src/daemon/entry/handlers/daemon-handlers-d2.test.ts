/**
 * Daemon Handler Effect Tests (Phase D2)
 *
 * Tests for the Effect twins of the orphan-tracker handlers:
 *   reapOrphanedProcessGroupsEffect, forceKillAllTrackedProcessGroupsEffect,
 *   clearTrackedPidsEffect.
 *
 * Orphan-tracker effects have no service dependencies. The command-run cases
 * moved to `domain/usecase/handle-command-run.test.ts`.
 */

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearTrackedPidsEffect,
  forceKillAllTrackedProcessGroupsEffect,
  reapOrphanedProcessGroupsEffect,
} from '../../services/service-interfaces.js';

// ---------------------------------------------------------------------------
// Module mocks — keep the orphan pid file out of the real machine state
// ---------------------------------------------------------------------------

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  access: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// orphan-tracker Effect twins (no service dependencies required)
// ---------------------------------------------------------------------------

describe('reapOrphanedProcessGroupsEffect', () => {
  it('resolves with { reaped: 0, checked: 0 } when no pids file exists', async () => {
    const result = await Effect.runPromise(reapOrphanedProcessGroupsEffect);
    expect(result).toEqual({ reaped: 0, checked: 0 });
  });

  it('result has numeric reaped and checked fields', async () => {
    const result = await Effect.runPromise(reapOrphanedProcessGroupsEffect);
    expect(typeof result.reaped).toBe('number');
    expect(typeof result.checked).toBe('number');
  });
});

describe('forceKillAllTrackedProcessGroupsEffect', () => {
  it('returns 0 when no process groups are tracked', async () => {
    const result = await Effect.runPromise(forceKillAllTrackedProcessGroupsEffect);
    expect(result).toBe(0);
  });
});

describe('clearTrackedPidsEffect', () => {
  it('completes without error when no pids file exists', async () => {
    await expect(Effect.runPromise(clearTrackedPidsEffect)).resolves.toBeUndefined();
  });
});
