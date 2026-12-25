import { describe, expect, test } from 'vitest';

import { classifyMachineActionScope } from './classify-machine-action-scope.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
  TaskChangeStreamEntry,
} from '../../../domain/entities/machine-action-stream.js';

function configEntry(
  seq: number,
  chatroomId = 'room-a',
  role = 'builder',
  workingDir = '/repo/a'
): AgentConfigStreamEntry {
  return {
    seq,
    kind: 'agent_config',
    event: {
      eventId: `event-${seq}`,
      seq,
      _creationTime: seq,
      machineId: 'machine-1',
      chatroomId,
      role,
      agentType: 'remote',
      agentHarness: 'pi-sdk',
      model: 'model-a',
      workingDir,
    },
  };
}

function startCommand(
  seq: number,
  chatroomId = 'room-a',
  role = 'builder',
  workingDir = '/repo/a',
  reason = 'user.start'
): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `start-${seq}`,
    deadline: 120_000,
    timestamp: 1_000,
    command: {
      type: 'agent.requestStart',
      requestId: `request-${seq}`,
      chatroomId,
      role,
      agentHarness: 'pi-sdk',
      model: 'model-a',
      workingDir,
      reason,
      wantResume: false,
    },
  };
}

function taskChange(seq: number, chatroomId = 'room-a'): TaskChangeStreamEntry {
  return {
    seq,
    kind: 'task_change',
    chatroomId,
    taskId: `task-${seq}`,
    role: 'builder',
    op: 'upsert',
    origin: 'ingress',
    task: {
      taskId: `task-${seq}`,
      chatroomId,
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    },
  };
}

describe('classifyMachineActionScope', () => {
  test('routes chatroom config, commands, and task changes to chatroom scopes', () => {
    expect(classifyMachineActionScope(configEntry(1, 'room-a', 'Builder', '/repo/a/'))).toEqual({
      scopeKey: 'chatroom:room-a',
      laneKey: 'agent:room-a:builder:/repo/a',
    });
    expect(classifyMachineActionScope(startCommand(2, 'room-a', 'Builder', '/repo/a/'))).toEqual({
      scopeKey: 'chatroom:room-a',
      laneKey: 'agent:room-a:builder:/repo/a',
    });
    expect(classifyMachineActionScope(taskChange(3, 'room-b'))).toEqual({
      scopeKey: 'chatroom:room-b',
    });
    expect(
      classifyMachineActionScope(startCommand(4, 'room-a', 'builder', '/repo/a', 'user.restart'))
    ).toEqual({
      scopeKey: 'chatroom:room-a',
    });
  });

  test('falls back to workspace and machine scopes for non-chatroom entries', () => {
    expect(
      classifyMachineActionScope({
        seq: 5,
        kind: 'agent_command',
        commandId: 'cmd-5',
        deadline: 1,
        timestamp: 1,
        command: { type: 'daemon.gitRefresh', workingDir: '/repo/a/' },
      } as unknown as MachineActionStreamEntry)
    ).toEqual({ scopeKey: 'workspace:/repo/a' });
    expect(
      classifyMachineActionScope({
        seq: 6,
        kind: 'agent_command',
        commandId: 'cmd-6',
        deadline: 1,
        timestamp: 1,
        command: { type: 'daemon.ping' },
      } as unknown as MachineActionStreamEntry)
    ).toEqual({ scopeKey: 'machine' });
  });
});
