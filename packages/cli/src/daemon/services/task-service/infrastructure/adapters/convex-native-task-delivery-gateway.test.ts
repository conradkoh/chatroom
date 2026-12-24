import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createConvexNativeTaskDeliveryGateway } from './convex-native-task-delivery-gateway.js';
import { api } from '../../../../../api.js';

function backendRow() {
  return {
    taskId: 'task_1',
    chatroomId: 'room_1',
    status: 'pending' as const,
    assignedTo: 'user_1',
    updatedAt: 1000,
    createdAt: 900,
    agentConfig: {
      role: 'builder',
      machineId: 'machine_1',
      agentHarness: 'cursor-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/ws',
    },
    taskContent: 'Do the thing',
  };
}

describe('createConvexNativeTaskDeliveryGateway.getTaskPresence', () => {
  test('queries the task presence endpoint with the machine and task ids', async () => {
    const query = vi.fn(async () => ({ exists: false }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    await expect(
      gateway.getTaskPresence({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
      })
    ).resolves.toEqual({ exists: false });

    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.getTaskPresence, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
    });
  });

  test('reports a row as present only when the payload confirms it', async () => {
    const query = vi.fn(async () => ({ exists: true }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    await expect(
      gateway.getTaskPresence({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
      })
    ).resolves.toEqual({ exists: true });
  });

  test('rejects a malformed payload instead of treating it as a deleted task', async () => {
    const query = vi.fn(async () => ({ exists: 'yes' }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    await expect(
      gateway.getTaskPresence({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
      })
    ).rejects.toThrow('Invalid daemon.taskStatus.getTaskPresence payload');
  });
});

describe('createConvexNativeTaskDeliveryGateway.loadAssignedTaskForAction', () => {
  test('queries the exact-task endpoint and maps to the daemon AssignedTaskWithContent shape', async () => {
    const query = vi.fn(async () => backendRow());
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    const result = await gateway.loadAssignedTaskForAction({
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
      role: 'builder',
    });

    expect(query).toHaveBeenCalledWith(api.machines.getAssignedTaskForAction, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
      role: 'builder',
    });
    expect(result?.taskId).toBe('task_1');
    expect(result?.chatroomId).toBe('room_1');
    expect(result?.taskContent).toBe('Do the thing');
    expect(result?.agentConfig.role).toBe('builder');
  });

  test('returns null when the backend has no row', async () => {
    const query = vi.fn(async () => null);
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    const result = await gateway.loadAssignedTaskForAction({
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'missing',
      role: 'builder',
    });

    expect(result).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  test('rejects a malformed wire row instead of mapping it', async () => {
    const query = vi.fn(async () => ({ taskId: 'task_1' }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    await expect(
      gateway.loadAssignedTaskForAction({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
        role: 'builder',
      })
    ).rejects.toThrow('Invalid machines.getAssignedTaskForAction payload');
  });
});

function promptWrites(mutation: ReturnType<typeof vi.fn>) {
  return mutation.mock.calls
    .filter(([fn]) => getFunctionName(fn as never) === 'promptRecords:writeDeliveredPrompt')
    .map(([, args]) => args as Record<string, unknown>);
}

describe('prompt observation', () => {
  test('passes the composer hint through unchanged', async () => {
    const hint = { messageId: 'msg_1' };
    const query = vi.fn(async () => ({ fullCliOutput: 'BODY', promptRecord: hint }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query,
    });

    await expect(
      gateway.loadDeliveryPrompt({
        sessionId: 'session_1',
        chatroomId: 'room_1',
        role: 'builder',
        taskId: 'task_1',
      })
    ).resolves.toEqual({ fullCliOutput: 'BODY', promptRecord: hint });
  });

  test('submits the exact confirmed text after the receipt', async () => {
    const mutation = vi.fn(async (_fn: unknown, _args?: Record<string, unknown>) => undefined);
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => ({ fullCliOutput: 'BODY' })),
    });

    await gateway.recordReceipt({
      sessionId: 'session_1',
      chatroomId: 'room_1',
      role: 'builder',
      taskId: 'task_1',
      harnessSessionId: 'sess_1',
    });
    gateway.writeDeliveredPromptObservation({
      sessionId: 'session_1',
      chatroomId: 'room_1',
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
      observedAt: 4242,
      harness: 'cursor-sdk',
      systemKey: 'sys-key-1',
      text: 'EXACT\nTEXT',
    });

    const receiptCalls = mutation.mock.calls.filter(
      ([fn]) => getFunctionName(fn as never) === 'taskDeliveryReceipts:record'
    );
    expect(receiptCalls).toHaveLength(1);
    expect(receiptCalls[0][1]).toMatchObject({
      sessionId: 'session_1',
      chatroomId: 'room_1',
      role: 'builder',
      taskId: 'task_1',
      harnessSessionId: 'sess_1',
      deliveryKind: 'native_inject',
    });

    const calls = promptWrites(mutation);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      sessionId: 'session_1',
      chatroomId: 'room_1',
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
      observedAt: 4242,
      harness: 'cursor-sdk',
      systemKey: 'sys-key-1',
      text: 'EXACT\nTEXT',
    });
    expect(calls[0].attemptId).toMatch(/^[0-9a-f-]{36}$/);

    const receiptIndex = mutation.mock.calls.findIndex(
      ([fn]) => getFunctionName(fn as never) === 'taskDeliveryReceipts:record'
    );
    const promptIndex = mutation.mock.calls.findIndex(
      ([fn]) => getFunctionName(fn as never) === 'promptRecords:writeDeliveredPrompt'
    );
    expect(receiptIndex).toBeGreaterThanOrEqual(0);
    expect(promptIndex).toBeGreaterThan(receiptIndex);
  });

  test('confirms metadata only when text is omitted', async () => {
    const mutation = vi.fn(async () => undefined);
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => ({ fullCliOutput: 'BODY' })),
    });

    gateway.writeDeliveredPromptObservation({
      sessionId: 'session_1',
      chatroomId: 'room_1',
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
      observedAt: 4242,
    });

    const calls = promptWrites(mutation);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty('text');
    expect(calls[0]).toMatchObject({
      observedAt: 4242,
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
    });
    expect(calls[0].attemptId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('an unavailable endpoint changes nothing and makes one attempt', async () => {
    const mutation = vi.fn(async (_fn: unknown, _args?: Record<string, unknown>) => {
      throw new Error('fetch failed');
    });
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => ({ fullCliOutput: 'BODY' })),
    });

    expect(
      gateway.writeDeliveredPromptObservation({
        sessionId: 'session_1',
        chatroomId: 'room_1',
        messageId: 'msg_1',
        taskId: 'task_1',
        role: 'builder',
        deliveryKind: 'native_inject',
        observedAt: 4242,
        text: 'TEXT',
      })
    ).toBeUndefined();

    await Promise.resolve();
    expect(mutation).toHaveBeenCalledOnce();
  });
});

describe('createConvexNativeTaskDeliveryGateway.applyTaskProjection', () => {
  const fact = {
    machineId: 'machine_1',
    taskId: 'task_1',
    status: 'acknowledged' as const,
    occurredAt: 1000,
    order: { journalId: 'journal-1', sequence: 3 },
    assignedTo: 'builder',
    acknowledgedAt: 1000,
  };

  test('pushes one fact batch to daemon.taskProjection.apply and returns the results', async () => {
    const mutation = vi.fn(async () => ({ results: ['applied'] }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.applyTaskProjection({
        sessionId: 'session_1',
        machineId: 'machine_1',
        facts: [fact],
      })
    ).resolves.toEqual(['applied']);

    expect(mutation).toHaveBeenCalledWith(api.daemon.taskProjection.apply, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      facts: [fact],
    });
  });

  test('rejects a malformed result payload instead of dropping facts', async () => {
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => ({ results: ['unknown'] })),
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.applyTaskProjection({
        sessionId: 'session_1',
        machineId: 'machine_1',
        facts: [fact],
      })
    ).rejects.toThrow('Invalid daemon.taskProjection.apply payload');
  });

  test('rejects a result list that does not match the fact count', async () => {
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => ({ results: [] })),
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.applyTaskProjection({
        sessionId: 'session_1',
        machineId: 'machine_1',
        facts: [fact],
      })
    ).rejects.toThrow('expected 1 results, got 0');
  });

  test('has no legacy backend claim mutation', () => {
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query: vi.fn(async () => undefined),
    });

    expect(gateway).not.toHaveProperty('claimPendingTask');
  });

  test('has no legacy backend release mutation', () => {
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => undefined),
      query: vi.fn(async () => undefined),
    });

    expect(gateway).not.toHaveProperty('releaseTaskAfterTurnFailure');
  });
});

describe('createConvexNativeTaskDeliveryGateway.promoteNextTask', () => {
  test('calls the daemon ingress promotion endpoint and returns the parsed outcome', async () => {
    const mutation = vi.fn(async () => ({
      promoted: true,
      reason: 'success',
      taskId: 'task-promoted',
    }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.promoteNextTask({
        sessionId: 'session_1',
        machineId: 'machine_1',
        chatroomId: 'room_1',
      })
    ).resolves.toEqual({ promoted: true, reason: 'success', taskId: 'task-promoted' });

    expect(mutation).toHaveBeenCalledWith(api.tasks.promoteNextTaskForDaemon, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      chatroomId: 'room_1',
    });
  });

  test('rejects a malformed promotion payload', async () => {
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation: vi.fn(async () => ({ promoted: 'yes' })),
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.promoteNextTask({
        sessionId: 'session_1',
        machineId: 'machine_1',
        chatroomId: 'room_1',
      })
    ).rejects.toThrow('Invalid tasks.promoteNextTaskForDaemon payload');
  });
});

describe('createConvexNativeTaskDeliveryGateway sync-failure reporting', () => {
  const failure = {
    state: 'failed' as const,
    reason: 'backend_rejected' as const,
    error: 'daemon.taskProjection.apply returned rejected',
    attempts: 1,
    firstFailureAt: 1_000,
    lastAttemptAt: 1_000,
  };
  const order = { journalId: 'journal-1', sequence: 3 };

  test('recordSyncFailure targets the recordSyncFailure mutation and returns the recorded flag', async () => {
    const mutation = vi.fn(async () => ({ recorded: true }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.recordSyncFailure({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
        failure,
        order,
        daemonStatus: 'in_progress',
      })
    ).resolves.toBe(true);

    expect(mutation).toHaveBeenCalledWith(api.daemon.taskStatus.recordSyncFailure, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
      failure,
      order,
      daemonStatus: 'in_progress',
    });
  });

  test('recordSyncFailure treats a false or missing recorded flag as not recorded', async () => {
    for (const response of [{ recorded: false }, {}]) {
      const gateway = createConvexNativeTaskDeliveryGateway({
        mutation: vi.fn(async () => response),
        query: vi.fn(async () => undefined),
      });

      await expect(
        gateway.recordSyncFailure({
          sessionId: 'session_1',
          machineId: 'machine_1',
          taskId: 'task_1',
          failure,
          order,
          daemonStatus: 'in_progress',
        })
      ).resolves.toBe(false);
    }
  });

  test('clearSyncFailure sends the tracked expectations and returns the cleared flag', async () => {
    const mutation = vi.fn(async () => ({ cleared: true }));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.clearSyncFailure({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
        expectedReason: 'backend_rejected',
        expectedFirstFailureAt: 1_000,
      })
    ).resolves.toBe(true);

    expect(mutation).toHaveBeenCalledWith(api.daemon.taskStatus.clearSyncFailure, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
      expectedReason: 'backend_rejected',
      expectedFirstFailureAt: 1_000,
    });
  });

  test('clearSyncFailure omits undefined expectations and coerces a missing flag to false', async () => {
    const mutation = vi.fn(async () => ({}));
    const gateway = createConvexNativeTaskDeliveryGateway({
      mutation,
      query: vi.fn(async () => undefined),
    });

    await expect(
      gateway.clearSyncFailure({
        sessionId: 'session_1',
        machineId: 'machine_1',
        taskId: 'task_1',
      })
    ).resolves.toBe(false);

    expect(mutation).toHaveBeenCalledWith(api.daemon.taskStatus.clearSyncFailure, {
      sessionId: 'session_1',
      machineId: 'machine_1',
      taskId: 'task_1',
    });
  });
});
