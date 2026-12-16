import { describe, expect, test } from 'vitest';

import { createInMemoryTaskDeliverySnapshotStore } from './in-memory-task-delivery-snapshot-store.js';
import type { TaskDeliverySnapshot } from '../../service/ports/task-delivery-snapshot.js';

function snapshot(
  taskId: string,
  stagedAt: number,
  fullCliOutput = 'staged prompt'
): TaskDeliverySnapshot {
  return {
    task: {
      taskId,
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 1,
      createdAt: 1,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
      taskContent: `task ${taskId}`,
    },
    prompt: { fullCliOutput },
    stagedAt,
  };
}

describe('createInMemoryTaskDeliverySnapshotStore', () => {
  test('returns a live entry without consuming it and counts hits', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    const staged = snapshot('task-1', now);

    store.put({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1', snapshot: staged });

    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(staged);
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(staged);
    expect(store.stats()).toEqual({ hits: 2, misses: 0, evictions: 0, size: 1 });
  });

  test('peeks a live entry without changing stats or recency', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ maxEntries: 2, now: () => now });
    const first = snapshot('task-1', now);
    store.put({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1', snapshot: first });
    store.put({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-2',
      snapshot: snapshot('task-2', now),
    });

    expect(store.peek({ chatroomId: 'room-1', role: ' Builder ', taskId: 'task-1' })).toBe(first);
    expect(store.stats()).toEqual({ hits: 0, misses: 0, evictions: 0, size: 2 });
    expect(store.peek({ chatroomId: 'room-1', role: 'builder', taskId: 'task-3' })).toBeUndefined();
    expect(store.stats()).toEqual({ hits: 0, misses: 0, evictions: 0, size: 2 });
  });

  test('normalizes the role in keys and keeps chatroom/task keys separate', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    store.put({
      chatroomId: 'room-1',
      role: ' Builder ',
      taskId: 'task-1',
      snapshot: snapshot('task-1', now),
    });

    expect(store.get({ chatroomId: 'room-1', role: 'BUILDER', taskId: 'task-1' })).toBeDefined();
    expect(store.get({ chatroomId: 'room-2', role: 'builder', taskId: 'task-1' })).toBeUndefined();
    expect(store.get({ chatroomId: 'room-1', role: 'reviewer', taskId: 'task-1' })).toBeUndefined();
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-2' })).toBeUndefined();
    expect(store.stats()).toEqual({ hits: 1, misses: 3, evictions: 0, size: 1 });
  });

  test('expires entries after the TTL and counts expiry as a miss and an eviction', () => {
    let now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ ttlMs: 500, now: () => now });
    store.put({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      snapshot: snapshot('task-1', now),
    });

    now = 1_499;
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBeDefined();
    now = 1_500;
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBeUndefined();
    expect(store.stats()).toEqual({ hits: 1, misses: 1, evictions: 1, size: 0 });
  });

  test('bounds capacity and evicts the least recently used entry', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({
      maxEntries: 2,
      now: () => now,
    });
    for (const taskId of ['task-1', 'task-2']) {
      store.put({
        chatroomId: 'room-1',
        role: 'builder',
        taskId,
        snapshot: snapshot(taskId, now),
      });
    }
    // task-1 becomes the most recently used; task-2 is now the oldest.
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBeDefined();
    store.put({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-3',
      snapshot: snapshot('task-3', now),
    });

    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-2' })).toBeUndefined();
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBeDefined();
    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-3' })).toBeDefined();
    expect(store.stats()).toEqual({ hits: 3, misses: 1, evictions: 1, size: 2 });
  });

  test('evicts explicitly and idempotently', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    store.put({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      snapshot: snapshot('task-1', now),
    });

    store.evict({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
    store.evict({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBeUndefined();
    expect(store.stats()).toEqual({ hits: 0, misses: 1, evictions: 1, size: 0 });
  });

  test('replaces an existing entry without counting an eviction', () => {
    const now = 1_000;
    const store = createInMemoryTaskDeliverySnapshotStore({ maxEntries: 1, now: () => now });
    const first = snapshot('task-1', now, 'first');
    const second = snapshot('task-1', now, 'second');
    store.put({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1', snapshot: first });
    store.put({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1', snapshot: second });

    expect(store.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(second);
    expect(store.stats()).toEqual({ hits: 1, misses: 0, evictions: 0, size: 1 });
  });
});
