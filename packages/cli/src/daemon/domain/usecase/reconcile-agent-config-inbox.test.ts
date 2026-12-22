import { describe, expect, it } from 'vitest';

import {
  ackWorkerCount,
  advancesRolePointer,
  configEntryKey,
  configRoleKey,
  configSlotKey,
  planAgentConfigBatch,
  selectAgentConfigEventRejection,
  shouldScheduleAckRetry,
  supersedesSlotEvent,
  toAgentConfigEntry,
  type AgentConfigReconcileEvent,
} from './reconcile-agent-config-inbox.js';

function event(overrides: Partial<AgentConfigReconcileEvent> = {}): AgentConfigReconcileEvent {
  return {
    eventId: 'event-1',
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

describe('config keys', () => {
  it('normalizes surrounding whitespace and trailing slashes from a directory', () => {
    expect(configEntryKey('room-1', 'builder', '  /repo/a//  ')).toBe('room-1:builder:/repo/a');
    expect(configEntryKey('room-1', 'builder', '/repo/b\\')).toBe('room-1:builder:/repo/b');
    expect(configEntryKey('room-1', 'builder', '/repo/c')).toBe('room-1:builder:/repo/c');
  });

  it('lowercases the role in the role key', () => {
    expect(configRoleKey('room-1', 'Builder')).toBe('room-1:builder');
  });

  it('keys a slot by chatroom, lowercased role, and normalized directory', () => {
    expect(configEntryKey('room-1', 'Builder', '/repo/a/')).toBe('room-1:builder:/repo/a');
  });

  it('reads the newest role slot without a directory and the exact slot with one', () => {
    const slots = new Map([['room-1:builder', 'room-1:builder:/repo/b']]);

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

describe('slot revision', () => {
  it('supersedes an absent or older slot revision', () => {
    expect(supersedesSlotEvent(undefined, 100)).toBe(true);
    expect(supersedesSlotEvent(50, 100)).toBe(true);
  });

  it('keeps an equal or newer slot revision', () => {
    expect(supersedesSlotEvent(100, 100)).toBe(false);
    expect(supersedesSlotEvent(150, 100)).toBe(false);
  });
});

describe('advancesRolePointer', () => {
  it('moves the pointer when the role slot is absent or older', () => {
    expect(advancesRolePointer(100, undefined)).toBe(true);
    expect(advancesRolePointer(100, 50)).toBe(true);
  });

  it('keeps the pointer when the role slot is equal or newer', () => {
    expect(advancesRolePointer(100, 100)).toBe(false);
    expect(advancesRolePointer(100, 150)).toBe(false);
  });
});

describe('toAgentConfigEntry', () => {
  it('copies the config fields of one event', () => {
    expect(
      toAgentConfigEntry(event({ agentHarness: 'codex-sdk', model: 'm', workingDir: '/w' }))
    ).toStrictEqual({
      agentHarness: 'codex-sdk',
      model: 'm',
      workingDir: '/w',
    });
  });
});

describe('planAgentConfigBatch', () => {
  it('keeps event order and gives each event its slot and role key', () => {
    const events = [
      event({ eventId: 'p1', _creationTime: 100, workingDir: '/repo/a' }),
      event({ eventId: 'p2', _creationTime: 200, workingDir: '/repo/b/' }),
      event({ eventId: 'p3', _creationTime: 300, workingDir: '/repo/a' }),
    ];

    const plan = planAgentConfigBatch(events);

    expect(plan.map((entry) => entry.eventId)).toStrictEqual(['p1', 'p2', 'p3']);
    expect(plan.map((entry) => entry.configKey)).toStrictEqual([
      'room-1:builder:/repo/a',
      'room-1:builder:/repo/b',
      'room-1:builder:/repo/a',
    ]);
    expect(plan.map((entry) => entry.roleKey)).toStrictEqual([
      'room-1:builder',
      'room-1:builder',
      'room-1:builder',
    ]);
    expect(plan[0]?.event).toBe(events[0]);
  });

  it('plans an empty batch for no events', () => {
    expect(planAgentConfigBatch([])).toStrictEqual([]);
  });
});

describe('ackWorkerCount', () => {
  it('caps the workers at eight and never exceeds the pending count', () => {
    expect(ackWorkerCount(0)).toBe(0);
    expect(ackWorkerCount(3)).toBe(3);
    expect(ackWorkerCount(8)).toBe(8);
    expect(ackWorkerCount(40)).toBe(8);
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
