import { describe, expect, test } from 'vitest';

import {
  mapMachineActionStreamAck,
  mapMachineActionStreamHead,
  mapMachineActionStreamPage,
} from './map-machine-action-stream.js';

function configRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'event-1',
    _creationTime: 123,
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-a',
    workingDir: '/repo/a',
    status: 'processed',
    createdAt: 456,
    seq: 7,
    processedAt: 900,
    ...overrides,
  };
}

function page(overrides: Record<string, unknown> = {}) {
  return {
    streamId: 'stream-1',
    entries: [{ seq: 7, kind: 'agent_config', event: configRow() }],
    hasMore: true,
    ...overrides,
  };
}

describe('mapMachineActionStreamPage', () => {
  test('maps one configuration entry to the daemon contract fields', () => {
    expect(mapMachineActionStreamPage(page())).toEqual({
      streamId: 'stream-1',
      entries: [
        {
          seq: 7,
          kind: 'agent_config',
          event: {
            eventId: 'event-1',
            seq: 7,
            _creationTime: 123,
            machineId: 'machine-1',
            chatroomId: 'room-1',
            role: 'builder',
            agentType: 'remote',
            agentHarness: 'opencode-sdk',
            model: 'model-a',
            workingDir: '/repo/a',
          },
        },
      ],
      hasMore: true,
    });
  });

  test('accepts a null stream identity for a backend with no stream head', () => {
    expect(
      mapMachineActionStreamPage(page({ streamId: null, entries: [], hasMore: false }))
    ).toEqual({
      streamId: null,
      entries: [],
      hasMore: false,
    });
  });

  test('rejects a missing, empty, or non-string stream identity', () => {
    const { streamId: _streamId, ...withoutStreamId } = page();
    expect(() => mapMachineActionStreamPage(withoutStreamId)).toThrow();
    expect(() => mapMachineActionStreamPage(page({ streamId: '' }))).toThrow();
    expect(() => mapMachineActionStreamPage(page({ streamId: 7 }))).toThrow();
  });

  test('fails when a configuration entry carries no stream position', () => {
    const { seq: _seq, ...withoutSeq } = configRow();
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: withoutSeq }] })
      )
    ).toThrow();
  });

  test('fails when the entry position disagrees with its event position', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 8 }) }] })
      )
    ).toThrow(/does not match event seq/);
  });

  test('fails when an event position is not a non-negative integer', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 7.5 }) }] })
      )
    ).toThrow(/seq/);
  });

  test('rejects an unknown entry kind', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'unknown_kind', event: configRow() }] })
      )
    ).toThrow();
  });

  test('rejects a configuration row with an unknown field', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({
          entries: [{ seq: 7, kind: 'agent_config', event: configRow({ unexpectedField: true }) }],
        })
      )
    ).toThrow(/unexpectedField/);
  });

  test('maps task change upsert and delete entries to the daemon task contract', () => {
    const task = {
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
      requestsNativeColdSession: true,
    };
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 11,
            kind: 'task_change',
            chatroomId: 'room-1',
            taskId: 'task-1',
            role: 'builder',
            op: 'upsert',
            task,
            origin: 'ingress',
          },
          {
            seq: 12,
            kind: 'task_change',
            chatroomId: 'room-1',
            taskId: 'task-1',
            role: 'builder',
            op: 'delete',
            task: null,
            origin: 'legacy_transition',
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 11,
        kind: 'task_change',
        chatroomId: 'room-1',
        taskId: 'task-1',
        role: 'builder',
        op: 'upsert',
        origin: 'ingress',
        task: {
          taskId: 'task-1',
          chatroomId: 'room-1',
          status: 'pending',
          assignedTo: 'builder',
          updatedAt: 2_000,
          createdAt: 1_000,
          agentConfig: { role: 'builder', machineId: 'machine-1' },
          requestsNativeColdSession: true,
        },
      },
      {
        seq: 12,
        kind: 'task_change',
        chatroomId: 'room-1',
        taskId: 'task-1',
        role: 'builder',
        op: 'delete',
        origin: 'legacy_transition',
        task: null,
      },
    ]);
  });

  test('maps a role_placement task change origin', () => {
    const task = {
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 13,
            kind: 'task_change',
            chatroomId: 'room-1',
            taskId: 'task-1',
            role: 'builder',
            op: 'upsert',
            task,
            origin: 'role_placement',
          },
        ],
      })
    );
    expect(mapped.entries[0]).toMatchObject({
      seq: 13,
      kind: 'task_change',
      taskId: 'task-1',
      op: 'upsert',
      origin: 'role_placement',
      task: { taskId: 'task-1', status: 'pending' },
    });
  });

  test('rejects a task change entry with an unknown op or origin', () => {
    const base = {
      seq: 11,
      kind: 'task_change',
      chatroomId: 'room-1',
      taskId: 'task-1',
      role: 'builder',
      op: 'upsert',
      task: null,
      origin: 'ingress',
    };
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [{ ...base, op: 'replace' }] }))
    ).toThrow();
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [{ ...base, origin: 'unknown' }] }))
    ).toThrow();
  });

  test('rejects a task change whose op disagrees with its task row', () => {
    const base = {
      seq: 11,
      kind: 'task_change',
      chatroomId: 'room-1',
      taskId: 'task-1',
      role: 'builder',
      origin: 'ingress',
    };
    const task = {
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [{ ...base, op: 'upsert', task: null }] }))
    ).toThrow(/upsert task change must carry a task row/);
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [{ ...base, op: 'delete', task }] }))
    ).toThrow(/delete task change must carry a null task row/);
  });

  test('maps start, restart, and stop command entries to the daemon contract', () => {
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 8,
            kind: 'agent_command',
            commandId: 'cmd-1',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'agent.requestStart',
              requestId: 'request-1',
              chatroomId: 'room-1',
              role: 'builder',
              agentHarness: 'opencode-sdk',
              model: 'model-a',
              workingDir: '/repo/a',
              reason: 'user.start',
              wantResume: false,
            },
          },
          {
            seq: 9,
            kind: 'agent_command',
            commandId: 'cmd-2',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'agent.restart',
              requestId: 'request-2',
              chatroomId: 'room-1',
              role: 'builder',
              agentHarness: 'opencode-sdk',
              model: 'model-a',
              workingDir: '/repo/a',
              correlationId: 'correlation-2',
              wantResume: true,
            },
          },
          {
            seq: 10,
            kind: 'agent_command',
            commandId: 'cmd-3',
            deadline: Number.MAX_SAFE_INTEGER,
            timestamp: 1_000,
            teamSwitchChatroomId: 'room-1',
            command: { type: 'agent.stop', chatroomId: 'room-1' },
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 8,
        kind: 'agent_command',
        commandId: 'cmd-1',
        deadline: 10_000,
        timestamp: 1_000,
        command: {
          type: 'agent.requestStart',
          requestId: 'request-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: 'model-a',
          workingDir: '/repo/a',
          reason: 'user.start',
          wantResume: false,
        },
      },
      expect.objectContaining({
        seq: 9,
        command: expect.objectContaining({ type: 'agent.restart' }),
      }),
      expect.objectContaining({
        seq: 10,
        teamSwitchChatroomId: 'room-1',
        command: expect.objectContaining({ type: 'agent.stop' }),
      }),
    ]);
  });

  test('maps a task_complete command entry to the daemon contract', () => {
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 11,
            kind: 'agent_command',
            commandId: 'cmd-4',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'task_complete',
              chatroomId: 'room-1',
              role: 'builder',
              taskId: 'task-1',
            },
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 11,
        kind: 'agent_command',
        commandId: 'cmd-4',
        deadline: 10_000,
        timestamp: 1_000,
        command: {
          type: 'task_complete',
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
        },
      },
    ]);
  });

  test('maps a task_promote command entry to the daemon contract', () => {
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 12,
            kind: 'agent_command',
            commandId: 'cmd-5',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'task_promote',
              chatroomId: 'room-1',
            },
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 12,
        kind: 'agent_command',
        commandId: 'cmd-5',
        deadline: 10_000,
        timestamp: 1_000,
        command: {
          type: 'task_promote',
          chatroomId: 'room-1',
        },
      },
    ]);
  });

  test('maps a team_switch command entry to the daemon contract', () => {
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 13,
            kind: 'agent_command',
            commandId: 'cmd-6',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'team_switch',
              chatroomId: 'room-1',
              entryPointRole: 'planner',
            },
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 13,
        kind: 'agent_command',
        commandId: 'cmd-6',
        deadline: 10_000,
        timestamp: 1_000,
        command: {
          type: 'team_switch',
          chatroomId: 'room-1',
          entryPointRole: 'planner',
        },
      },
    ]);
  });

  test('maps an agent_wake command entry to the daemon contract', () => {
    const mapped = mapMachineActionStreamPage(
      page({
        hasMore: false,
        entries: [
          {
            seq: 14,
            kind: 'agent_command',
            commandId: 'cmd-7',
            deadline: 10_000,
            timestamp: 1_000,
            command: {
              type: 'agent_wake',
              chatroomId: 'room-1',
              workspaceId: 'workspace-1',
              workingDir: '/repo/wake',
              roles: ['builder', 'coordinator'],
            },
          },
        ],
      })
    );

    expect(mapped.entries).toEqual([
      {
        seq: 14,
        kind: 'agent_command',
        commandId: 'cmd-7',
        deadline: 10_000,
        timestamp: 1_000,
        command: {
          type: 'agent_wake',
          chatroomId: 'room-1',
          workspaceId: 'workspace-1',
          workingDir: '/repo/wake',
          roles: ['builder', 'coordinator'],
        },
      },
    ]);
  });

  test('rejects a command entry with an unknown command type or missing id', () => {
    const commandEntry = {
      seq: 8,
      kind: 'agent_command',
      commandId: 'cmd-1',
      deadline: 10_000,
      timestamp: 1_000,
      command: { type: 'agent.unknown', chatroomId: 'room-1' },
    };
    expect(() => mapMachineActionStreamPage(page({ entries: [commandEntry] }))).toThrow();
    expect(() =>
      mapMachineActionStreamPage(
        page({
          entries: [
            {
              ...commandEntry,
              command: { type: 'task_complete', chatroomId: 'room-1', role: 'builder' },
            },
          ],
        })
      )
    ).toThrow();
    const { commandId: _commandId, ...withoutId } = {
      ...commandEntry,
      command: { type: 'agent.stop', chatroomId: 'room-1' },
    };
    expect(() => mapMachineActionStreamPage(page({ entries: [withoutId] }))).toThrow();
  });

  test('rejects unknown event fields and unknown page fields', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({
          entries: [{ seq: 7, kind: 'agent_config', event: configRow({ unexpected: true }) }],
        })
      )
    ).toThrow();
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [], hasMore: false, unexpected: true }))
    ).toThrow();
  });
});

describe('mapMachineActionStreamHead and acknowledgement', () => {
  test('parses the head and acknowledgement payloads with a stream identity', () => {
    expect(
      mapMachineActionStreamHead({ streamId: 'stream-1', seq: 7, acknowledgedSeq: 5 })
    ).toEqual({
      streamId: 'stream-1',
      seq: 7,
      acknowledgedSeq: 5,
    });
    expect(mapMachineActionStreamHead({ streamId: null, seq: 0, acknowledgedSeq: 0 })).toEqual({
      streamId: null,
      seq: 0,
      acknowledgedSeq: 0,
    });
    expect(mapMachineActionStreamAck({ streamId: 'stream-1', acknowledgedSeq: 5 })).toEqual({
      streamId: 'stream-1',
      acknowledgedSeq: 5,
    });
    expect(mapMachineActionStreamAck({ streamId: null, acknowledgedSeq: 0 })).toEqual({
      streamId: null,
      acknowledgedSeq: 0,
    });
  });

  test('rejects a missing, empty, or non-string stream identity', () => {
    expect(() => mapMachineActionStreamHead({ seq: 7, acknowledgedSeq: 5 })).toThrow();
    expect(() =>
      mapMachineActionStreamHead({ streamId: '', seq: 7, acknowledgedSeq: 5 })
    ).toThrow();
    expect(() => mapMachineActionStreamHead({ streamId: 7, seq: 7, acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ streamId: '', acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ streamId: 7, acknowledgedSeq: 5 })).toThrow();
  });

  test('rejects a negative or non-numeric position', () => {
    expect(() =>
      mapMachineActionStreamHead({ streamId: 'stream-1', seq: -1, acknowledgedSeq: 0 })
    ).toThrow();
    expect(() =>
      mapMachineActionStreamAck({ streamId: 'stream-1', acknowledgedSeq: 'five' })
    ).toThrow();
  });
});
