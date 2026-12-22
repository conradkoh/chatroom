import { describe, expect, it } from 'vitest';

import {
  applyConfigEvent,
  configSlotKey,
  configStateForSlot,
  EMPTY_APPLIED_AGENT_CONFIG_STATE,
  nextApplicableSeq,
  seedLegacyConfig,
  selectAgentConfigEventRejection,
  shouldScheduleAckRetry,
  type AgentConfigReconcileEvent,
  type AppliedAgentConfigState,
} from './reconcile-agent-config-inbox.js';

function event(overrides: Partial<AgentConfigReconcileEvent> = {}): AgentConfigReconcileEvent {
  return {
    eventId: 'event-1',
    seq: 1,
    _creationTime: 100,
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-default',
    workingDir: '/repo/a',
    ...overrides,
  };
}

function state(overrides: Partial<AppliedAgentConfigState> = {}): AppliedAgentConfigState {
  return { ...EMPTY_APPLIED_AGENT_CONFIG_STATE, ...overrides };
}

describe('config keys', () => {
  it('normalizes the role and directory into a slot key', () => {
    expect(configSlotKey({}, 'room-1', 'Builder', '  /repo/a//  ')).toBe('room-1:builder:/repo/a');
    expect(configSlotKey({}, 'room-1', 'builder', '/repo/b\\')).toBe('room-1:builder:/repo/b');
    expect(configSlotKey({}, 'room-1', 'builder', '/repo/c')).toBe('room-1:builder:/repo/c');
  });

  it('reads the newest role slot without a directory and the exact slot with one', () => {
    const slots = { 'room-1:builder': 'room-1:builder:/repo/b' };

    expect(configSlotKey(slots, 'room-1', 'Builder', undefined)).toBe('room-1:builder:/repo/b');
    expect(configSlotKey(slots, 'room-1', 'builder', '/repo/a/')).toBe('room-1:builder:/repo/a');
    expect(configSlotKey(slots, 'room-1', 'reviewer', undefined)).toBeUndefined();
  });
});

describe('selectAgentConfigEventRejection', () => {
  it('accepts an event for this machine with a remote agent', () => {
    expect(selectAgentConfigEventRejection(event(), 'machine-1')).toBeUndefined();
  });

  it('rejects an event for another machine', () => {
    expect(selectAgentConfigEventRejection(event({ machineId: 'machine-2' }), 'machine-1')).toBe(
      'foreign-machine'
    );
  });

  it('rejects a non-remote agent type', () => {
    expect(selectAgentConfigEventRejection(event({ agentType: 'local' }), 'machine-1')).toBe(
      'non-remote'
    );
  });

  it('reports the foreign machine first when both checks fail', () => {
    expect(
      selectAgentConfigEventRejection(
        event({ machineId: 'machine-2', agentType: 'local' }),
        'machine-1'
      )
    ).toBe('foreign-machine');
  });
});

describe('nextApplicableSeq', () => {
  it('returns the position right after the cursor', () => {
    expect(
      nextApplicableSeq(state({ appliedSeq: 2 }), [event({ seq: 3 }), event({ seq: 4 })])
    ).toBe(3);
  });

  it('waits on a gap instead of skipping ahead', () => {
    expect(
      nextApplicableSeq(state({ appliedSeq: 2 }), [event({ seq: 4 }), event({ seq: 5 })])
    ).toBeUndefined();
  });

  it('ignores events at or below the cursor', () => {
    expect(
      nextApplicableSeq(state({ appliedSeq: 3 }), [event({ seq: 2 }), event({ seq: 3 })])
    ).toBeUndefined();
  });
});

describe('applyConfigEvent', () => {
  it('upserts the slot, moves the role pointer, and advances the cursor', () => {
    const next = applyConfigEvent(state(), event({ seq: 1 }), undefined);

    expect(next.appliedSeq).toBe(1);
    expect(next.configs['room-1:builder:/repo/a']).toStrictEqual({
      agentHarness: 'opencode-sdk',
      model: 'model-default',
      workingDir: '/repo/a',
      seq: 1,
    });
    expect(next.latestSlotKeyByRole['room-1:builder']).toBe('room-1:builder:/repo/a');
  });

  it('moves the role pointer to the newest applied slot in seq order', () => {
    const first = applyConfigEvent(
      state(),
      event({ seq: 1, workingDir: '/repo/a', model: 'model-a' }),
      undefined
    );
    const second = applyConfigEvent(
      first,
      event({ seq: 2, workingDir: '/repo/b', model: 'model-b' }),
      undefined
    );

    expect(second.latestSlotKeyByRole['room-1:builder']).toBe('room-1:builder:/repo/b');
    expect(second.configs['room-1:builder:/repo/a']?.model).toBe('model-a');
  });

  it('advances the cursor for a rejected event without shaping a slot', () => {
    const next = applyConfigEvent(state(), event({ seq: 1 }), 'non-remote');

    expect(next.appliedSeq).toBe(1);
    expect(next.configs).toEqual({});
    expect(next.latestSlotKeyByRole).toEqual({});
  });
});

describe('seedLegacyConfig', () => {
  it('writes the slot at cursor zero without moving the stream cursor', () => {
    const next = seedLegacyConfig(
      state({ appliedSeq: 4 }),
      event({ model: 'legacy-model' }),
      undefined
    );

    expect(next.appliedSeq).toBe(4);
    expect(next.configs['room-1:builder:/repo/a']).toMatchObject({
      model: 'legacy-model',
      seq: 0,
    });
  });

  it('leaves the prefix unchanged for a rejected legacy row', () => {
    const base = state();
    expect(seedLegacyConfig(base, event(), 'foreign-machine')).toBe(base);
  });
});

describe('configStateForSlot', () => {
  const covered = state({
    appliedSeq: 3,
    configs: {
      'room-1:builder:/repo/a': {
        agentHarness: 'opencode-sdk',
        model: 'model-a',
        workingDir: '/repo/a',
        seq: 2,
      },
    },
    latestSlotKeyByRole: { 'room-1:builder': 'room-1:builder:/repo/a' },
  });

  it('returns ready when an applied configuration covers the slot', () => {
    expect(configStateForSlot(covered, 3, 'room-1:builder:/repo/a')).toBe('ready');
  });

  it('keeps a covered slot ready while the cursor is behind or the head is unknown', () => {
    expect(configStateForSlot(covered, 5, 'room-1:builder:/repo/a')).toBe('ready');
    expect(configStateForSlot(covered, undefined, 'room-1:builder:/repo/a')).toBe('ready');
  });

  it('returns syncing while the cursor is behind the stream head', () => {
    expect(configStateForSlot(state({ appliedSeq: 1 }), 3, 'room-1:builder:/repo/a')).toBe(
      'syncing'
    );
  });

  it('returns syncing when the stream head is not known yet', () => {
    expect(configStateForSlot(state(), undefined, 'room-1:builder:/repo/a')).toBe('syncing');
  });

  it('returns absent only when the cursor reached the head and no config covers the slot', () => {
    expect(configStateForSlot(state({ appliedSeq: 3 }), 3, 'room-1:builder:/repo/a')).toBe(
      'absent'
    );
    expect(configStateForSlot(state({ appliedSeq: 3 }), 3, undefined)).toBe('absent');
  });
});

describe('shouldScheduleAckRetry', () => {
  it('schedules only when active, untimed, and still pending', () => {
    expect(
      shouldScheduleAckRetry({ stopped: false, timerScheduled: false, stillPending: true })
    ).toBe(true);
  });

  it('skips a stopped service, an existing timer, or a released event', () => {
    expect(
      shouldScheduleAckRetry({ stopped: true, timerScheduled: false, stillPending: true })
    ).toBe(false);
    expect(
      shouldScheduleAckRetry({ stopped: false, timerScheduled: true, stillPending: true })
    ).toBe(false);
    expect(
      shouldScheduleAckRetry({ stopped: false, timerScheduled: false, stillPending: false })
    ).toBe(false);
  });
});
