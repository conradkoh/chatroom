/**
 * Chatroom kind and ephemeral setup — the pure rules.
 *
 * The phase table is derived from facts, so it can be checked without a
 * database. The name rule is the only generated user-visible text in the
 * backend.
 */

import { describe, expect, test } from 'vitest';

import {
  defaultEphemeralName,
  deriveEphemeralCleanupState,
  deriveEphemeralPhase,
  EPHEMERAL_DELETE_DEADLINE_MS,
  EPHEMERAL_DELETE_LEASE_MS,
  ephemeralCleanupKindValidator,
  ephemeralCleanupStateValidator,
  isMainChatroom,
  normalizeChatroomType,
} from './chatroom';
import { EPHEMERAL_START_RUN_DEADLINE_MS } from './ephemeral-start';

function validatorMembers(validator: unknown): string[] {
  return (validator as { members: readonly { value: string }[] }).members.map(
    (member) => member.value
  );
}

describe('chatroom type', () => {
  test('an absent type reads as main', () => {
    expect(normalizeChatroomType(undefined)).toBe('main');
    expect(normalizeChatroomType('main')).toBe('main');
    expect(normalizeChatroomType('ephemeral')).toBe('ephemeral');
  });

  test('only an explicit ephemeral row is not main', () => {
    expect(isMainChatroom({})).toBe(true);
    expect(isMainChatroom({ type: 'main' })).toBe(true);
    expect(isMainChatroom({ type: 'ephemeral' })).toBe(false);
  });
});

describe('deriveEphemeralPhase', () => {
  test('a new setup prepares before the copy', () => {
    expect(deriveEphemeralPhase({})).toBe('preparing');
    expect(deriveEphemeralPhase({ requestStatus: 'queued' })).toBe('preparing');
    expect(deriveEphemeralPhase({ requestStatus: 'claimed' })).toBe('preparing');
    expect(deriveEphemeralPhase({ requestStatus: 'running' })).toBe('preparing');
  });

  test('a finished copy starts while the request still runs', () => {
    expect(deriveEphemeralPhase({ requestStatus: 'claimed', copyCompletedAt: 1 })).toBe('starting');
    expect(deriveEphemeralPhase({ requestStatus: 'running', copyCompletedAt: 1 })).toBe('starting');
    // A ready request without a finished copy never reads as ready.
    expect(deriveEphemeralPhase({ requestStatus: 'ready' })).toBe('starting');
  });

  test('ready needs both the request and the copy', () => {
    expect(deriveEphemeralPhase({ requestStatus: 'ready', copyCompletedAt: 1 })).toBe('ready');
  });

  test('a terminal request failure is failed', () => {
    expect(deriveEphemeralPhase({ requestStatus: 'failed', copyCompletedAt: 1 })).toBe('failed');
    expect(deriveEphemeralPhase({ requestStatus: 'timed_out' })).toBe('failed');
  });

  test('an absent request reads ready from the setup facts', () => {
    expect(deriveEphemeralPhase({ copyCompletedAt: 1 })).toBe('ready');
    expect(deriveEphemeralPhase({})).toBe('preparing');
  });

  test('a delete state wins over the setup phase', () => {
    expect(
      deriveEphemeralPhase({
        requestStatus: 'ready',
        copyCompletedAt: 1,
        deleteState: 'requested',
      })
    ).toBe('deleting');
    expect(deriveEphemeralPhase({ requestStatus: 'failed', deleteState: 'claimed' })).toBe(
      'deleting'
    );
    expect(deriveEphemeralPhase({ requestStatus: 'ready', deleteState: 'failed' })).toBe(
      'delete-failed'
    );
  });

  test('a cancelled start has no phase', () => {
    expect(deriveEphemeralPhase({ requestStatus: 'cancelled' })).toBe('preparing');
    expect(
      deriveEphemeralPhase({
        requestStatus: 'cancelled',
        copyCompletedAt: 1,
      })
    ).toBe('preparing');
  });
});

describe('deriveEphemeralCleanupState', () => {
  test('the cleanup validators match their documented literals', () => {
    expect(validatorMembers(ephemeralCleanupKindValidator)).toEqual(['delete', 'archive']);
    expect(validatorMembers(ephemeralCleanupStateValidator)).toEqual(['pending', 'failed']);
  });

  test('the cleanup state reads the queue', () => {
    expect(deriveEphemeralCleanupState(undefined)).toBeUndefined();
    expect(deriveEphemeralCleanupState('requested')).toBe('pending');
    expect(deriveEphemeralCleanupState('claimed')).toBe('pending');
    expect(deriveEphemeralCleanupState('failed')).toBe('failed');
  });
});

describe('defaultEphemeralName', () => {
  test('derives a bounded name from the parent and the UTC time', () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5);
    expect(defaultEphemeralName('Main room', at)).toBe('Main room · ephemeral 03:04');
  });

  test('falls back when the parent has no name and stays inside the rename limit', () => {
    expect(defaultEphemeralName(undefined, Date.UTC(2026, 0, 2, 3, 4, 5))).toBe(
      'Chatroom · ephemeral 03:04'
    );
    const long = defaultEphemeralName('x'.repeat(200), Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(long.length).toBeLessThanOrEqual(100);
  });
});

describe('delete constants', () => {
  test('a delete lease is shorter than its queue deadline', () => {
    expect(EPHEMERAL_DELETE_LEASE_MS).toBeGreaterThan(0);
    expect(EPHEMERAL_DELETE_DEADLINE_MS).toBeGreaterThan(EPHEMERAL_DELETE_LEASE_MS);
  });

  test('a delete queue deadline outlives the longest start run', () => {
    expect(EPHEMERAL_DELETE_DEADLINE_MS).toBeGreaterThan(EPHEMERAL_START_RUN_DEADLINE_MS);
  });
});
