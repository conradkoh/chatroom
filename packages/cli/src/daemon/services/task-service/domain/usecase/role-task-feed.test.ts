import { describe, expect, test } from 'vitest';

import { diffRoleTaskFeed, groupRoleTaskFeed, roleTaskFeedKey } from './role-task-feed.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';

function task(overrides: {
  taskId: string;
  role?: string;
  chatroomId?: string;
  status?: AssignedTask['status'];
  updatedAt?: number;
  assignedTo?: string;
  requestsNativeColdSession?: boolean;
}): AssignedTask {
  const role = overrides.role ?? 'builder';
  return {
    taskId: overrides.taskId,
    chatroomId: overrides.chatroomId ?? 'room-1',
    status: overrides.status ?? 'pending',
    assignedTo: overrides.assignedTo ?? role,
    updatedAt: overrides.updatedAt ?? 1_000,
    createdAt: 900,
    agentConfig: { role, machineId: 'machine-1' },
    ...(overrides.requestsNativeColdSession === undefined
      ? {}
      : { requestsNativeColdSession: overrides.requestsNativeColdSession }),
  };
}

describe('role-task-feed', () => {
  test('groups tasks by chatroom and role and keeps each role tasks', () => {
    const builder = task({ taskId: 'task-builder' });
    const reviewer = task({ taskId: 'task-reviewer', role: 'Reviewer' });

    const groups = groupRoleTaskFeed([builder, reviewer]);

    expect([...groups.keys()]).toEqual(['room-1:builder', 'room-1:reviewer']);
    expect(groups.get(roleTaskFeedKey('room-1', 'Reviewer'))).toMatchObject({
      chatroomId: 'room-1',
      role: 'Reviewer',
      tasks: [reviewer],
    });
    expect(groups.get('room-1:builder')?.tasks).toEqual([builder]);
  });

  test('a reordered feed emits no change', () => {
    const first = task({ taskId: 'task-1' });
    const second = task({ taskId: 'task-2', updatedAt: 2_000 });

    const previous = groupRoleTaskFeed([first, second]);
    const changes = diffRoleTaskFeed(previous, groupRoleTaskFeed([second, first]));

    expect(changes).toEqual([]);
  });

  test('a revision bump changes only that role and carries its tasks', () => {
    const builder = task({ taskId: 'task-builder' });
    const reviewer = task({ taskId: 'task-reviewer', role: 'reviewer' });
    const previous = groupRoleTaskFeed([builder, reviewer]);

    const bumpedBuilder = { ...builder, updatedAt: 5_000 };
    const changes = diffRoleTaskFeed(previous, groupRoleTaskFeed([bumpedBuilder, reviewer]));

    expect(changes).toEqual([{ chatroomId: 'room-1', role: 'builder', tasks: [bumpedBuilder] }]);
  });

  test('a status, assignment or cold-session change alters the signature', () => {
    const base = task({ taskId: 'task-1' });
    const previous = groupRoleTaskFeed([base]);

    const variants: AssignedTask[] = [
      { ...base, status: 'in_progress' },
      { ...base, assignedTo: 'reviewer' },
      { ...base, requestsNativeColdSession: true },
    ];
    for (const variant of variants) {
      const changes = diffRoleTaskFeed(previous, groupRoleTaskFeed([variant]));
      expect(changes).toHaveLength(1);
      expect(changes[0]?.tasks).toEqual([variant]);
    }
  });

  test('a role leaving the feed reports its chatroom, role and empty tasks', () => {
    const builder = task({ taskId: 'task-builder' });
    const planner = task({ taskId: 'task-planner', role: 'Planner' });
    const previous = groupRoleTaskFeed([builder, planner]);

    const changes = diffRoleTaskFeed(previous, groupRoleTaskFeed([builder]));

    expect(changes).toEqual([{ chatroomId: 'room-1', role: 'Planner', tasks: [] }]);
  });
});
