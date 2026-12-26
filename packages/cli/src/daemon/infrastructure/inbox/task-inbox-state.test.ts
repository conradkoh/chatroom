import { describe, expect, it } from 'vitest';

import { TaskInboxState } from './task-inbox-state.js';
import { createInMemoryTaskStateRepository } from './task-state-repository.js';

function row(taskId: string, role = 'builder') {
  return {
    taskId: taskId as never,
    chatroomId: 'room-1' as never,
    status: 'pending' as const,
    assignedTo: role,
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role, machineId: 'machine-1', agentHarness: 'cursor-sdk' },
    participant: { lastSeenAction: null, lastSeenAt: null, lastStatus: null },
  };
}

describe('TaskInboxState', () => {
  it('is uninitialized until the bootstrap snapshot is replaced', () => {
    const state = new TaskInboxState();

    expect(state.isInitialized()).toBe(false);
    state.replace([]);
    expect(state.isInitialized()).toBe(true);
  });

  it('replaces bootstrap state and filters by role', () => {
    const state = new TaskInboxState();
    state.replace([row('task-1'), row('task-2', 'planner')]);

    expect(state.listForRole('room-1', 'BUILDER')).toHaveLength(1);
    expect(state.listForRole('room-1', 'planner')[0]?.taskId).toBe('task-2');
    expect(state.getForRole('room-1', 'builder', 'task-1')?.taskId).toBe('task-1');
    expect(state.getForRole('other-room', 'builder', 'task-1')).toBeNull();
  });

  it('keeps a completed row out of active lists and returns it from getForRole', () => {
    const state = new TaskInboxState();
    state.replace([
      row('active'),
      { ...row('done'), status: 'completed' as const, updatedAt: 100 },
    ]);

    expect(state.listForRole('room-1', 'builder').map((task) => task.taskId)).toEqual(['active']);
    expect(state.listAll().map((task) => task.taskId)).toEqual(['active']);
    expect(state.getForRole('room-1', 'builder', 'done')).toMatchObject({
      taskId: 'done',
      status: 'completed',
      updatedAt: 100,
    });
  });

  it('rejects an active row at or below a completed row revision and adopts a newer one', () => {
    const state = new TaskInboxState();
    state.replace([{ ...row('done'), status: 'completed' as const, updatedAt: 100 }]);

    expect(state.upsert([{ ...row('done'), updatedAt: 99 }])).toBe('stale');
    expect(state.upsert([{ ...row('done'), updatedAt: 100 }])).toBe('stale');
    expect(state.getForRole('room-1', 'builder', 'done')).toMatchObject({
      status: 'completed',
      updatedAt: 100,
    });

    expect(state.upsert([{ ...row('done'), status: 'pending', updatedAt: 101 }])).toBe('applied');
    expect(state.getForRole('room-1', 'builder', 'done')).toMatchObject({
      status: 'pending',
      updatedAt: 101,
    });
  });

  describe('reconcileStatuses', () => {
    it('rehydrates missing tasks, updates status, and removes departed active tasks', () => {
      const state = new TaskInboxState();
      state.replace([row('stale'), row('existing')]);

      state.reconcileStatuses([
        { ...row('existing'), status: 'acknowledged' as const, updatedAt: 2 },
        { ...row('rehydrated'), updatedAt: 3 },
      ]);

      expect(state.getForRole('room-1', 'builder', 'stale')).toBeNull();
      expect(state.getForRole('room-1', 'builder', 'existing')).toMatchObject({
        status: 'acknowledged',
        updatedAt: 2,
      });
      expect(state.getForRole('room-1', 'builder', 'rehydrated')).toMatchObject({
        status: 'pending',
        updatedAt: 3,
      });
    });

    it('keeps a completed row and rejects a stale snapshot row for it', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('done'), status: 'completed' as const, updatedAt: 100 }]);

      state.reconcileStatuses([{ ...row('done'), updatedAt: 99 }]);

      expect(state.getForRole('room-1', 'builder', 'done')).toMatchObject({
        status: 'completed',
        updatedAt: 100,
      });
      expect(state.listForRole('room-1', 'builder')).toEqual([]);
    });
  });

  describe('replaceRole', () => {
    it('rehydrates the role, removes entries absent from the feed, and accepts a later row', () => {
      const state = new TaskInboxState();
      state.replace([
        { ...row('stale'), updatedAt: 100 },
        { ...row('kept'), status: 'pending' as const },
        row('planner-task', 'planner'),
      ]);

      state.replaceRole('room-1', 'builder', [
        { ...row('kept'), status: 'acknowledged' as const, updatedAt: 2 },
        { ...row('rehydrated'), updatedAt: 3 },
        row('other-role', 'planner'),
      ]);

      expect(state.getForRole('room-1', 'builder', 'stale')).toBeNull();
      expect(state.getForRole('room-1', 'builder', 'kept')).toMatchObject({
        status: 'acknowledged',
        updatedAt: 2,
      });
      expect(state.getForRole('room-1', 'builder', 'rehydrated')).toMatchObject({
        status: 'pending',
        updatedAt: 3,
      });
      expect(state.getForRole('room-1', 'builder', 'other-role')).toBeNull();
      expect(state.getForRole('room-1', 'planner', 'planner-task')).toMatchObject({
        taskId: 'planner-task',
      });
      // A removed active row leaves no tombstone behind.
      expect(state.upsert([{ ...row('stale'), updatedAt: 100 }])).toBe('applied');
    });

    it('does not regress a newer local status with a stale feed row', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('task-1'), status: 'in_progress' as const, updatedAt: 200 }]);

      state.replaceRole('room-1', 'builder', [
        { ...row('task-1'), status: 'pending' as const, updatedAt: 100 },
      ]);

      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'in_progress',
        updatedAt: 200,
      });
    });

    it('ignores rows for another chatroom and replaces only the requested role', () => {
      const state = new TaskInboxState();
      state.replace([row('builder-task'), { ...row('other-chatroom'), chatroomId: 'room-2' }]);

      state.replaceRole('room-1', 'builder', []);

      expect(state.getForRole('room-1', 'builder', 'builder-task')).toBeNull();
      expect(state.getForRole('room-2', 'builder', 'other-chatroom')).toMatchObject({
        taskId: 'other-chatroom',
      });
    });
  });

  describe('clearRole', () => {
    it('removes the role entries while leaving other roles intact', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('builder-task'), updatedAt: 100 }, row('planner-task', 'planner')]);

      state.clearRole('room-1', 'Builder');

      expect(state.getForRole('room-1', 'builder', 'builder-task')).toBeNull();
      expect(state.getForRole('room-1', 'planner', 'planner-task')).toMatchObject({
        taskId: 'planner-task',
      });
      expect(state.upsert([{ ...row('builder-task'), updatedAt: 100 }])).toBe('applied');
    });
  });

  describe('remove', () => {
    it('removes the row without recording a tombstone', () => {
      const state = new TaskInboxState();
      state.replace([row('task-1')]);

      expect(state.remove('room-1', 'builder', 'task-1')).toBe(true);
      expect(state.getForRole('room-1', 'builder', 'task-1')).toBeNull();
      expect(state.upsert([{ ...row('task-1'), status: 'pending', updatedAt: 100 }])).toBe(
        'applied'
      );
      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({ updatedAt: 100 });
    });

    it('refuses a remove for a mismatched chatroom or role', () => {
      const state = new TaskInboxState();
      state.replace([row('task-1')]);

      expect(state.remove('room-2', 'builder', 'task-1')).toBe(false);
      expect(state.remove('room-1', 'planner', 'task-1')).toBe(false);
      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({ taskId: 'task-1' });
    });
  });

  describe('pruneSyncedCompleted', () => {
    it('deletes completed rows and leaves active rows in place', () => {
      const state = new TaskInboxState();
      state.replace([
        row('active'),
        { ...row('done'), status: 'completed' as const, updatedAt: 100 },
      ]);

      expect(state.pruneSyncedCompleted()).toBe(1);
      expect(state.getForRole('room-1', 'builder', 'done')).toBeNull();
      expect(state.getForRole('room-1', 'builder', 'active')).toMatchObject({ taskId: 'active' });
    });

    it('keeps a completed row that still has a pending sync', () => {
      const repository = createInMemoryTaskStateRepository();
      repository.upsert({ ...row('done'), status: 'in_progress', updatedAt: 100 });
      repository.completeTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'done',
        occurredAt: 200,
      });
      const state = new TaskInboxState(repository);

      expect(state.pruneSyncedCompleted()).toBe(0);
      expect(state.getForRole('room-1', 'builder', 'done')).not.toBeNull();

      repository.acknowledgeSync('done', 200);
      expect(state.pruneSyncedCompleted()).toBe(1);
      expect(state.getForRole('room-1', 'builder', 'done')).toBeNull();
    });
  });

  describe('markStatus', () => {
    it('applies a normal post-backend-success in_progress → pending patch', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('task-1'), status: 'in_progress' as const, updatedAt: 100 }]);

      expect(state.markStatus('room-1', 'builder', 'task-1', 'pending', 200)).toBe(true);

      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'pending',
        updatedAt: 200,
      });
    });

    it('refuses to regress a newer local snapshot with an older backend response', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('task-1'), status: 'in_progress' as const, updatedAt: 200 }]);

      expect(state.markStatus('room-1', 'builder', 'task-1', 'pending', 100)).toBe(false);

      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'in_progress',
        updatedAt: 200,
      });
    });

    it('refuses to regress equal-timestamp completed back to pending', () => {
      const state = new TaskInboxState();
      state.replace([{ ...row('task-1'), status: 'completed' as const, updatedAt: 100 }]);

      expect(state.markStatus('room-1', 'builder', 'task-1', 'pending', 100)).toBe(false);

      expect(state.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'completed',
        updatedAt: 100,
      });
    });

    it('returns false without creating a snapshot when nothing matches', () => {
      const state = new TaskInboxState();

      expect(state.markStatus('room-1', 'builder', 'task-1', 'pending', 100)).toBe(false);

      expect(state.listAll()).toHaveLength(0);
      expect(state.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    });
  });
});
