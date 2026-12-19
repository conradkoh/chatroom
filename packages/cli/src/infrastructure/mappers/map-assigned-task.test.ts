import type {
  AssignedTask as BackendAssignedTask,
  AssignedTaskView as BackendAssignedTaskView,
} from '@workspace/backend/src/domain/usecase/machine/assigned-tasks-types.js';
import {
  advanceTaskEnvelopeWorkflow,
  createTaskEnvelope,
  type TaskEnvelopeV1,
} from '@workspace/shared/domain/task-envelope';
import { describe, expect, test } from 'vitest';

import {
  mapAssignedTask,
  mapAssignedTaskList,
  mapAssignedTaskView,
  parseActiveTaskFeed,
  parseAssignedTaskView,
} from './map-assigned-task-view.js';
import { TaskAssigneeType } from '../../daemon/domain/entities/assigned-task.js';

const backendTask = {
  taskId: 'task_1',
  chatroomId: 'room_1',
  status: 'pending' as const,
  assignedTo: 'user_1',
  updatedAt: 1000,
  createdAt: 900,
  agentConfig: {
    role: 'builder',
    machineId: 'machine_1',
  },
  assignee: {
    type: TaskAssigneeType.Ephemeral,
    ephemeral: { agentHarness: 'cursor-sdk', model: 'gpt-4', workingDir: '/tmp/ws' },
  },
  participant: {
    lastSeenAction: 'waiting',
    lastSeenAt: 950,
  },
} as BackendAssignedTask;

describe('map-assigned-task', () => {
  test('mapAssignedTask preserves task view fields', () => {
    const mapped = mapAssignedTask(backendTask);

    expect(mapped.taskId).toBe('task_1');
    expect(mapped.chatroomId).toBe('room_1');
    expect(mapped.status).toBe('pending');
    expect(mapped.agentConfig.role).toBe('builder');
    expect(mapped.agentConfig.machineId).toBe('machine_1');
    expect(mapped.participant?.lastSeenAction).toBe('waiting');
  });

  test('mapAssignedTaskView includes taskContent', () => {
    const mapped = mapAssignedTaskView({
      ...backendTask,
      taskContent: 'Do the thing',
    } as BackendAssignedTaskView);

    expect(mapped.taskContent).toBe('Do the thing');
    expect(mapped.taskId).toBe('task_1');
    expect(mapped.assignee?.type).toBe(TaskAssigneeType.Ephemeral);
    if (mapped.assignee?.type !== TaskAssigneeType.Ephemeral)
      throw new Error('expected ephemeral assignee');
    expect(mapped.assignee.ephemeral.workingDir).toBe('/tmp/ws');
  });

  test('mapAssignedTaskView passes the explicit envelope through unchanged', () => {
    const envelope: TaskEnvelopeV1 = advanceTaskEnvelopeWorkflow(
      createTaskEnvelope({ conversationMode: 'code', sessionPolicy: 'new' })
    );
    expect(envelope.handoffWorkflow.phase).not.toBe('entry');

    const mapped = mapAssignedTaskView({
      ...backendTask,
      taskContent: 'Do the thing',
      taskEnvelope: envelope,
      startInNewSession: false,
    } as BackendAssignedTaskView);

    expect(mapped.taskEnvelope).toEqual(envelope);
    expect(mapped.taskEnvelope?.sessionPolicy).toBe('new');
    expect(mapped.taskEnvelope?.handoffWorkflow).toEqual(envelope.handoffWorkflow);
    expect(mapped.startInNewSession).toBe(false);
  });

  test('mapAssignedTaskList maps each row', () => {
    const mapped = mapAssignedTaskList([backendTask, backendTask]);

    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.taskId).toBe('task_1');
    expect(mapped[1]?.taskId).toBe('task_1');
  });

  test('parseAssignedTaskView validates and maps one action view', () => {
    const mapped = parseAssignedTaskView({
      taskId: 'task_1',
      chatroomId: 'room_1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 1000,
      createdAt: 900,
      agentConfig: { role: 'builder', machineId: 'machine_1' },
      taskContent: 'Do the thing',
    });

    expect(mapped.taskContent).toBe('Do the thing');
    expect(mapped.agentConfig).toEqual({ role: 'builder', machineId: 'machine_1' });
    expect(() => parseAssignedTaskView({ taskId: 'task_1' })).toThrow(
      'Invalid machines.getAssignedTaskForAction payload'
    );
  });
});

describe('parseActiveTaskFeed', () => {
  const wireRow = {
    taskId: 'task_1',
    chatroomId: 'room_1',
    status: 'acknowledged',
    assignedTo: 'builder',
    updatedAt: 1_700_000_000_000,
    createdAt: 1_699_999_000_000,
    agentConfig: { role: 'builder', machineId: 'machine_1' },
    requestsNativeColdSession: true,
  };

  test('maps a listActive payload to daemon tasks with literal values', () => {
    expect(parseActiveTaskFeed([wireRow])).toEqual([
      {
        taskId: 'task_1',
        chatroomId: 'room_1',
        status: 'acknowledged',
        assignedTo: 'builder',
        updatedAt: 1_700_000_000_000,
        createdAt: 1_699_999_000_000,
        agentConfig: { role: 'builder', machineId: 'machine_1' },
        assignee: undefined,
        participant: undefined,
        requestsNativeColdSession: true,
      },
    ]);
  });

  test('rejects a row with an unknown status and names the query and path', () => {
    expect(() => parseActiveTaskFeed([{ ...wireRow, status: 'completed' }])).toThrowError(
      /^Invalid daemon\.taskStatus\.listActive payload:.*\[0\]\.status/s
    );
  });

  test('rejects a payload that is not an array', () => {
    expect(() => parseActiveTaskFeed({ rows: [wireRow] })).toThrowError(
      /^Invalid daemon\.taskStatus\.listActive payload:/
    );
  });
});
