import { describe, expect, it } from 'vitest';

import {
  agentLifecycleDeliveryKey,
  buildExitedLifecycleFact,
  buildTaskReadLifecycleFact,
} from './agent-lifecycle-fact.js';

describe('agent lifecycle fact helpers', () => {
  it('buildExitedLifecycleFact omits audit-only fields', () => {
    const fact = buildExitedLifecycleFact(
      {
        sessionId: 'sess',
        machineId: 'machine',
        chatroomId: 'room',
        role: 'builder',
        pid: 0,
        stopReason: 'user.stop',
      },
      1_000
    );
    expect(fact).toEqual({
      kind: 'exited',
      chatroomId: 'room',
      role: 'builder',
      pid: 0,
      stopReason: 'user.stop',
      revisionKey: 'exited:chatroomId=room:role=builder:pid=0:emittedAt=1000',
      emittedAt: 1_000,
    });
    expect(fact).not.toHaveProperty('sessionId');
    expect(fact).not.toHaveProperty('machineId');
  });

  it('builds a task_read fact with revision, reason, and role-keyed delivery', () => {
    const fact = buildTaskReadLifecycleFact({
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-1',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 1_000,
      reason: 'turn_progress',
      emittedAt: 5_000,
    });
    expect(fact).toEqual({
      kind: 'task_read',
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-1',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 1_000,
      reason: 'turn_progress',
      revisionKey:
        'task_read:chatroomId=room:role=builder:taskId=task-1:expectedStatus=acknowledged:expectedUpdatedAt=1000:reason=turn_progress:emittedAt=5000',
      emittedAt: 5_000,
    });
    expect(agentLifecycleDeliveryKey('machine', fact)).toBe('machine:room:builder');
  });
});
