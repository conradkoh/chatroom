/**
 * Unit tests for the promote-next-task usecase
 *
 * All tests use injected mocks — no Convex runtime, no database.
 * The shared usecase guards the room through `canPromote` before it reads the
 * queue.
 */

import { describe, expect, test, vi } from 'vitest';

import { type PromoteNextTaskDeps, type QueuedMessage, promoteNextTask } from './promote-next-task';
import type { Id } from '../../../../convex/_generated/dataModel';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CHATROOM_ID = 'chatroom_rooms:test' as Id<'chatroom_rooms'>;
const QUEUE_MSG_ID_A = 'chatroom_messageQueue:a' as Id<'chatroom_messageQueue'>;
const TASK_ID_A = 'chatroom_tasks:a' as Id<'chatroom_tasks'>;

function makeQueueMsg(id: Id<'chatroom_messageQueue'>, queuePosition: number): QueuedMessage {
  return { _id: id, queuePosition };
}

function makeDeps(overrides: Partial<PromoteNextTaskDeps> = {}): PromoteNextTaskDeps {
  return {
    canPromote: vi.fn().mockResolvedValue(true),
    getOldestQueuedMessage: vi.fn().mockResolvedValue(makeQueueMsg(QUEUE_MSG_ID_A, 1)),
    promoteQueuedMessage: vi.fn().mockResolvedValue({ taskId: TASK_ID_A }),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests: happy path
// ---------------------------------------------------------------------------

describe('promoteNextTask — happy path', () => {
  test('promotes the oldest queued message', async () => {
    const deps = makeDeps();

    const result = await promoteNextTask(CHATROOM_ID, deps);

    expect(result).toEqual({ promoted: TASK_ID_A, reason: 'success' });
    expect(deps.getOldestQueuedMessage).toHaveBeenCalledWith(CHATROOM_ID);
    expect(deps.promoteQueuedMessage).toHaveBeenCalledWith(QUEUE_MSG_ID_A);
  });

  test('promotes the message with the lowest queuePosition when multiple exist', async () => {
    const deps = makeDeps({
      getOldestQueuedMessage: vi.fn().mockResolvedValue(makeQueueMsg(QUEUE_MSG_ID_A, 1)),
    });

    const result = await promoteNextTask(CHATROOM_ID, deps);

    expect(result.promoted).toBe(TASK_ID_A);
    expect(deps.promoteQueuedMessage).toHaveBeenCalledWith(QUEUE_MSG_ID_A);
  });

  test('queries the queue before promoting', async () => {
    const callOrder: string[] = [];
    const deps = makeDeps({
      getOldestQueuedMessage: vi.fn().mockImplementation(async () => {
        callOrder.push('getOldestQueuedMessage');
        return makeQueueMsg(QUEUE_MSG_ID_A, 1);
      }),
      promoteQueuedMessage: vi.fn().mockImplementation(async () => {
        callOrder.push('promoteQueuedMessage');
        return { taskId: TASK_ID_A };
      }),
    });

    await promoteNextTask(CHATROOM_ID, deps);

    expect(callOrder).toEqual(['getOldestQueuedMessage', 'promoteQueuedMessage']);
  });
});

// ---------------------------------------------------------------------------
// Tests: guards
// ---------------------------------------------------------------------------

describe('promoteNextTask — guards', () => {
  test('returns active_task_exists without reading or promoting the queue when canPromote is false', async () => {
    const deps = makeDeps({
      canPromote: vi.fn().mockResolvedValue(false),
    });

    const result = await promoteNextTask(CHATROOM_ID, deps);

    expect(result).toEqual({ promoted: null, reason: 'active_task_exists' });
    expect(deps.canPromote).toHaveBeenCalledWith(CHATROOM_ID);
    expect(deps.getOldestQueuedMessage).not.toHaveBeenCalled();
    expect(deps.promoteQueuedMessage).not.toHaveBeenCalled();
  });

  test('reads the queue only after canPromote allows promotion', async () => {
    const callOrder: string[] = [];
    const deps = makeDeps({
      canPromote: vi.fn().mockImplementation(async () => {
        callOrder.push('canPromote');
        return true;
      }),
      getOldestQueuedMessage: vi.fn().mockImplementation(async () => {
        callOrder.push('getOldestQueuedMessage');
        return makeQueueMsg(QUEUE_MSG_ID_A, 1);
      }),
    });

    await promoteNextTask(CHATROOM_ID, deps);

    expect(callOrder).toEqual(['canPromote', 'getOldestQueuedMessage']);
  });

  test('returns no_queued_tasks when queue is empty', async () => {
    const deps = makeDeps({
      getOldestQueuedMessage: vi.fn().mockResolvedValue(null),
    });

    const result = await promoteNextTask(CHATROOM_ID, deps);

    expect(result).toEqual({ promoted: null, reason: 'no_queued_tasks' });
    expect(deps.promoteQueuedMessage).not.toHaveBeenCalled();
  });

  test('returns no_queued_tasks when the queue row disappeared before promotion', async () => {
    const deps = makeDeps({
      promoteQueuedMessage: vi.fn().mockResolvedValue(null),
    });

    const result = await promoteNextTask(CHATROOM_ID, deps);

    expect(result).toEqual({ promoted: null, reason: 'no_queued_tasks' });
  });
});

// ---------------------------------------------------------------------------
// Tests: error propagation
// ---------------------------------------------------------------------------

describe('promoteNextTask — error propagation', () => {
  test('propagates errors thrown by promoteQueuedMessage', async () => {
    const deps = makeDeps({
      promoteQueuedMessage: vi.fn().mockRejectedValue(new Error('Promotion error')),
    });

    await expect(promoteNextTask(CHATROOM_ID, deps)).rejects.toThrow('Promotion error');
  });

  test('propagates errors thrown by getOldestQueuedMessage', async () => {
    const deps = makeDeps({
      getOldestQueuedMessage: vi.fn().mockRejectedValue(new Error('query failed')),
    });

    await expect(promoteNextTask(CHATROOM_ID, deps)).rejects.toThrow('query failed');
  });
});

// ---------------------------------------------------------------------------
// Tests: side-effect boundaries
// ---------------------------------------------------------------------------

describe('promoteNextTask — side-effect boundaries', () => {
  test('only promotes exactly one message per call', async () => {
    const deps = makeDeps({
      getOldestQueuedMessage: vi.fn().mockResolvedValue(makeQueueMsg(QUEUE_MSG_ID_A, 1)),
    });

    await promoteNextTask(CHATROOM_ID, deps);

    expect(deps.promoteQueuedMessage).toHaveBeenCalledTimes(1);
    expect(deps.promoteQueuedMessage).toHaveBeenCalledWith(QUEUE_MSG_ID_A);
  });

  test('passes exactly the chatroomId to getOldestQueuedMessage', async () => {
    const OTHER_ID = 'chatroom_rooms:other' as Id<'chatroom_rooms'>;
    const deps = makeDeps();

    await promoteNextTask(OTHER_ID, deps);

    expect(deps.getOldestQueuedMessage).toHaveBeenCalledWith(OTHER_ID);
  });
});
