import { describe, expect, it } from 'vitest';

import {
  buildTaskServiceDebugState,
  type TaskMirrorReconcileDebugState,
} from './task-service-debug-state.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import { TaskInboxState } from '../../../infrastructure/inbox/task-inbox-state.js';

const CHATROOM = 'room-1';

function task(taskId: string, chatroomId = CHATROOM, status: AssignedTask['status'] = 'pending') {
  return {
    taskId,
    chatroomId,
    status,
    assignedTo: 'planner',
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role: 'planner', machineId: 'machine-1' },
  } satisfies AssignedTask;
}

describe('buildTaskServiceDebugState', () => {
  it('reports the daemon-local read model for the requested chatroom only', () => {
    const taskInboxState = new TaskInboxState();
    taskInboxState.upsert([task('kept'), task('other-room', 'room-2')]);

    const state = buildTaskServiceDebugState({ taskInboxState, chatroomId: CHATROOM });

    expect(state.tasks.map((entry) => entry.taskId)).toEqual(['kept']);
    expect(state.knownTaskCount).toBe(2);
  });

  it('reports an empty read model when the inbox never received a task', () => {
    const state = buildTaskServiceDebugState({
      taskInboxState: new TaskInboxState(),
      chatroomId: CHATROOM,
    });

    expect(state.tasks).toEqual([]);
    expect(state.knownTaskCount).toBe(0);
    expect(state.mirrorReconcile).toEqual({
      attemptCount: 0,
      successCount: 0,
      failureCount: 0,
      inFlight: false,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastPass: null,
    });
  });

  it('reports the mirror reconcile safety-net stats it is given', () => {
    const mirrorReconcile: TaskMirrorReconcileDebugState = {
      attemptCount: 4,
      successCount: 3,
      failureCount: 1,
      inFlight: false,
      lastAttemptAt: 4_000,
      lastSuccessAt: 3_000,
      lastError: 'backend unavailable',
      lastPass: { added: 2, updated: 1, removed: 1, removalsSkippedByEpoch: 1 },
    };

    const state = buildTaskServiceDebugState({
      taskInboxState: new TaskInboxState(),
      chatroomId: CHATROOM,
      mirrorReconcile,
    });

    expect(state.mirrorReconcile).toEqual(mirrorReconcile);
  });
});
