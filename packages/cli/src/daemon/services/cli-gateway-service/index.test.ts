import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createCliGatewayService, snapshotSenderAgent } from './index.js';
import { api } from '../../../api.js';
import type { AssignedTask, AssignedTaskWithContent } from '../../domain/entities/assigned-task.js';
import type { HandoffWakeOutcome } from '../task-service/index.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.js';

type ResolveSenderAgent = Parameters<typeof createCliGatewayService>[0]['resolveSenderAgent'];

const inProgressTask: AssignedTask = {
  taskId: 'task-before',
  chatroomId: 'room-1',
  status: 'in_progress',
  assignedTo: 'planner',
  updatedAt: 2,
  createdAt: 1,
  agentConfig: { role: 'planner', machineId: 'machine-1' },
};

const nextTask: AssignedTaskWithContent = {
  taskId: 'task-next',
  chatroomId: 'room-1',
  status: 'pending',
  assignedTo: 'builder',
  updatedAt: 2,
  createdAt: 1,
  agentConfig: { role: 'builder', machineId: 'machine-1' },
  taskContent: 'next task',
};

function createService(
  result: Record<string, unknown>,
  events: string[],
  overrides: {
    resolveSenderAgent?: ResolveSenderAgent;
    snapshots?: ReturnType<typeof createInMemoryTaskDeliverySnapshotStore>;
    localHandoffWake?: boolean;
    notifyHandoffCommitted?: (args: { task: AssignedTask }) => Promise<HandoffWakeOutcome>;
    completeActiveTasksForRole?: (args: { chatroomId: string; role: string }) => readonly string[];
  } = {}
) {
  const listTasksForRole = vi.fn((): readonly AssignedTask[] => [inProgressTask]);
  const mutation = vi.fn(async (_endpoint: unknown, _args: unknown) => {
    events.push('backend');
    return result;
  });
  const loadAssignedTaskForAction = vi.fn(async () => {
    events.push('load');
    return { kind: 'found' as const, task: nextTask };
  });
  const recordHandoffOutcome = vi.fn(async () => {
    events.push('task-service');
  });
  const completeActiveTasksForRole = vi.fn(
    overrides.completeActiveTasksForRole ?? (() => [] as readonly string[])
  );
  const notifyHandoffCommitted = vi.fn(
    async (_args: { task: AssignedTask }): Promise<HandoffWakeOutcome> => {
      events.push('local-wake');
      if (overrides.notifyHandoffCommitted) {
        return overrides.notifyHandoffCommitted(_args);
      }
      return { status: 'delivered', deliveredTaskIds: [_args.task.taskId] };
    }
  );
  const logs: string[] = [];
  const snapshots = overrides.snapshots ?? createInMemoryTaskDeliverySnapshotStore();
  const service = createCliGatewayService({
    backend: { mutation } as never,
    port: 18765,
    machineId: 'machine-1',
    convexUrl: 'http://dev.test:3210',
    snapshots,
    ...(overrides.localHandoffWake !== undefined
      ? { localHandoffWake: overrides.localHandoffWake }
      : {}),
    taskService: {
      completeActiveTasksForRole,
      startTask: vi.fn(() => ({ kind: 'missing' as const })),
      loadAssignedTaskForAction,
      recordHandoffOutcome,
      listTasksForRole,
      notifyHandoffCommitted,
    },
    resolveSenderAgent: overrides.resolveSenderAgent ?? (() => undefined),
    log: (line) => logs.push(line),
  });
  return {
    service,
    mutation,
    loadAssignedTaskForAction,
    completeActiveTasksForRole,
    recordHandoffOutcome,
    notifyHandoffCommitted,
    listTasksForRole,
    logs,
    snapshots,
  };
}

const args = {
  sessionId: 'session-1',
  chatroomId: 'room-1',
  senderRole: 'planner',
  content: 'handoff content',
  targetRole: 'builder',
};

describe('CLI gateway service', () => {
  test('passes attachedFileIds through to the backend mutation unchanged', async () => {
    const events: string[] = [];
    const { service, mutation } = createService({ success: true, newTaskId: null }, events);

    await service.handoff({ ...args, targetRole: 'user', attachedFileIds: ['file-a', 'file-b'] });

    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      targetRole: 'user',
      attachedFileIds: ['file-a', 'file-b'],
    });
  });

  test('passes attachedArtifactIds through to the backend mutation unchanged', async () => {
    const events: string[] = [];
    const { service, mutation } = createService({ success: true, newTaskId: null }, events);

    await service.handoff({ ...args, attachedArtifactIds: ['a1', 'a2'] });

    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      attachedArtifactIds: ['a1', 'a2'],
    });
  });

  test('returns the locally derived completed task ids after recording the handoff outcome', async () => {
    const events: string[] = [];
    const { service, logs } = createService({ success: true, newTaskId: null }, events, {
      completeActiveTasksForRole: ({ role }) => {
        events.push(`complete:${role}`);
        return ['task-before'];
      },
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      completedTaskIds: ['task-before'],
    });

    expect(events).toEqual(['backend', 'complete:planner', 'task-service']);
    expect(logs).toContain('[CliGateway:completed tasks=task-before chatroom=room-1 role=planner]');
  });

  test('updates task service and adopts the next task before resolving', async () => {
    const events: string[] = [];
    const { service, loadAssignedTaskForAction, recordHandoffOutcome, logs } = createService(
      { success: true, newTaskId: 'task-next' },
      events
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(service.debugState().port).toBe(18765);
    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-next',
    });
    expect(recordHandoffOutcome).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
      targetRole: 'builder',
      nextTask,
      taskIds: ['task-before'],
    });
    expect(logs).toEqual([
      '[CliGateway:request handoff chatroom=room-1 role=planner]',
      '[CliGateway:backend result success=true]',
      '[CliGateway:task-service updated chatroom=room-1 role=planner adopted=task-next]',
    ]);
  });

  test('updates the sender task without loading a user handoff task', async () => {
    const events: string[] = [];
    const { service, loadAssignedTaskForAction, recordHandoffOutcome } = createService(
      { success: true, newTaskId: null },
      events
    );

    await service.handoff({ ...args, targetRole: 'user' });

    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(recordHandoffOutcome).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
      targetRole: 'user',
      nextTask: undefined,
      taskIds: ['task-before'],
    });
  });

  test('clears sender tasks and returns success when post-commit adoption fails', async () => {
    const events: string[] = [];
    const recordHandoffOutcome = vi.fn(async () => {
      events.push('task-service');
    });
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: {
        mutation: vi.fn(async () => ({ success: true, newTaskId: 'task-next' })),
      } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction: vi.fn(async () => {
          events.push('load');
          throw new Error('adoption failed');
        }),
        recordHandoffOutcome,
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
    });

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });
    expect(events).toEqual(['load', 'task-service']);
    expect(recordHandoffOutcome).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
      targetRole: 'builder',
    });
    expect(logs).toContain(
      '[CliGateway:post-commit sync failure chatroom=room-1 error=adoption failed]'
    );
  });

  test('does not resolve until durable handoff persistence completes', async () => {
    const events: string[] = [];
    let resolveDurable!: () => void;
    const durable = new Promise<void>((resolve) => {
      resolveDurable = resolve;
    });
    const service = createCliGatewayService({
      backend: { mutation: vi.fn(async () => ({ success: true, newTaskId: null })) } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => [inProgressTask]),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(() =>
          durable.then(() => {
            events.push('durable');
          })
        ),
      },
      resolveSenderAgent: () => undefined,
      log: () => undefined,
    });
    let settled = false;
    const pending = service.handoff({ ...args, targetRole: 'user' }).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveDurable();
    await pending;
    expect(events).toEqual(['durable']);
  });

  test('returns success and logs post-commit failures when durable persistence rejects', async () => {
    const logs: string[] = [];
    const error = new Error('sqlite unavailable');
    const recordHandoffOutcome = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(new Error('cleanup unavailable'));
    const service = createCliGatewayService({
      backend: { mutation: vi.fn(async () => ({ success: true, newTaskId: null })) } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => [inProgressTask]),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome,
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
    });
    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      success: true,
    });
    expect(recordHandoffOutcome).toHaveBeenCalledTimes(2);
    expect(logs).toContain(
      '[CliGateway:post-commit sync failure chatroom=room-1 error=sqlite unavailable]'
    );
    expect(logs).toContain(
      '[CliGateway:post-commit cleanup failure chatroom=room-1 error=cleanup unavailable]'
    );
  });

  test('logs and rethrows backend failures', async () => {
    const error = new Error('backend unavailable');
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: { mutation: vi.fn(async () => Promise.reject(error)) } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(),
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
    });

    await expect(service.handoff(args)).rejects.toBe(error);
    expect(logs).toEqual([
      '[CliGateway:request handoff chatroom=room-1 role=planner]',
      '[CliGateway:backend failure=backend unavailable]',
    ]);
  });
});

describe('sender agent snapshot', () => {
  const claude = { harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' };

  test('sends the running slot harness and model to the backend', async () => {
    const resolveSenderAgent = vi.fn(() => claude);
    const { service, mutation } = createService({ success: true, newTaskId: null }, [], {
      resolveSenderAgent,
    });

    await service.handoff({ ...args, targetRole: 'user' });

    expect(resolveSenderAgent).toHaveBeenCalledWith('room-1', 'planner');
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({ senderAgent: claude });
  });

  test('sends a harness-only snapshot when the slot has no model', async () => {
    const { service, mutation } = createService({ success: true, newTaskId: null }, [], {
      resolveSenderAgent: () => ({ harness: 'codex-sdk' }),
    });

    await service.handoff({ ...args, targetRole: 'user' });

    expect((mutation.mock.calls[0]?.[1] as { senderAgent: unknown }).senderAgent).toStrictEqual({
      harness: 'codex-sdk',
    });
  });

  test('omits senderAgent entirely when the resolver returns undefined', async () => {
    const { service, mutation } = createService({ success: true, newTaskId: null }, []);

    await service.handoff({ ...args, targetRole: 'user' });

    expect(mutation.mock.calls[0]?.[1]).not.toHaveProperty('senderAgent');
  });

  test('strips a client-supplied senderAgent when the daemon has no snapshot', async () => {
    const { service, mutation } = createService({ success: true, newTaskId: null }, []);

    await service.handoff({
      ...args,
      targetRole: 'user',
      senderAgent: { harness: 'opencode-sdk', model: 'spoofed' },
    } as never);

    expect(mutation.mock.calls[0]?.[1]).not.toHaveProperty('senderAgent');
  });

  test('overwrites a client-supplied senderAgent with the daemon snapshot', async () => {
    const { service, mutation } = createService({ success: true, newTaskId: null }, [], {
      resolveSenderAgent: () => claude,
    });

    await service.handoff({
      ...args,
      targetRole: 'user',
      senderAgent: { harness: 'opencode-sdk', model: 'spoofed' },
    } as never);

    expect(mutation.mock.calls[0]?.[1]).toMatchObject({ senderAgent: claude });
  });

  test('still completes the handoff when the resolver throws', async () => {
    const logs: string[] = [];
    const mutation = vi.fn(async (_endpoint: unknown, _args: unknown) => ({
      success: true,
      newTaskId: null,
    }));
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => []),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => {
        throw new Error('resolver down');
      },
      log: (line) => logs.push(line),
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      success: true,
    });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0]?.[1]).not.toHaveProperty('senderAgent');
    expect(logs).toContain(
      '[CliGateway:sender-agent unavailable chatroom=room-1 role=planner error=resolver down]'
    );
  });

  test('retries once without senderAgent when the backend rejects only that argument', async () => {
    const rejection =
      'ArgumentValidationError: Object contains extra field `senderAgent` that is not in the validator.';
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error(rejection))
      .mockResolvedValueOnce({ success: true, newTaskId: null });
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => []),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => claude,
      log: (line) => logs.push(line),
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      success: true,
    });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({ senderAgent: claude });
    expect(mutation.mock.calls[1]?.[1]).toMatchObject({
      chatroomId: 'room-1',
      senderRole: 'planner',
      targetRole: 'user',
    });
    expect(mutation.mock.calls[1]?.[1]).not.toHaveProperty('senderAgent');
    expect(logs).toContain(
      `[CliGateway:sender-agent fallback chatroom=room-1 role=planner error=${rejection}]`
    );
  });

  test('does not retry when the backend fails for a reason other than senderAgent', async () => {
    const error = new Error('backend unavailable');
    const mutation = vi.fn(async (_endpoint: unknown, _args: unknown) => Promise.reject(error));
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => []),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => claude,
      log: () => undefined,
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).rejects.toBe(error);
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  test('rethrows the retry failure when the backend still rejects without the snapshot', async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error('extra field `senderAgent` that is not in the validator'))
      .mockRejectedValueOnce(new Error('backend still broken'));
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        listTasksForRole: vi.fn((): readonly AssignedTask[] => []),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => claude,
      log: () => undefined,
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).rejects.toThrow(
      'backend still broken'
    );
    expect(mutation).toHaveBeenCalledTimes(2);
  });

  test('sends the snapshot resolved for the claimed sender role, never a client-supplied one', async () => {
    const resolveSenderAgent = vi.fn((_chatroomId: string, role: string) =>
      role === 'builder' ? { harness: 'codex-sdk', model: 'gpt-5-codex' } : claude
    );
    const { service, mutation } = createService({ success: true, newTaskId: null }, [], {
      resolveSenderAgent,
    });

    await service.handoff({
      ...args,
      senderRole: 'builder',
      targetRole: 'user',
      senderAgent: claude,
    } as never);

    expect(resolveSenderAgent).toHaveBeenCalledWith('room-1', 'builder');
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      senderRole: 'builder',
      senderAgent: { harness: 'codex-sdk', model: 'gpt-5-codex' },
    });
  });
});

describe('snapshotSenderAgent', () => {
  test('maps a running slot harness and model', () => {
    expect(
      snapshotSenderAgent({ harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' })
    ).toStrictEqual({
      harness: 'claude-sdk',
      model: 'anthropic/claude-sonnet-4',
    });
  });
  test('omits model when the slot has none', () => {
    expect(snapshotSenderAgent({ harness: 'codex-sdk', model: undefined })).toStrictEqual({
      harness: 'codex-sdk',
    });
  });
  test('returns undefined when the slot has no harness (idle or never started)', () => {
    expect(snapshotSenderAgent({ harness: undefined, model: 'm' })).toBeUndefined();
    expect(snapshotSenderAgent(undefined)).toBeUndefined();
  });
});

describe('target delivery snapshot staging', () => {
  function targetDeliveryTask(overrides: Record<string, unknown> = {}) {
    return {
      taskId: 'task-next',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2,
      createdAt: 1,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
      taskContent: 'next task',
      ...overrides,
    };
  }

  function targetDelivery(
    taskOverrides: Record<string, unknown> = {},
    promptOverrides: Record<string, unknown> = {}
  ) {
    return {
      task: targetDeliveryTask(taskOverrides),
      prompt: {
        fullCliOutput: 'STAGED PROMPT',
        promptRecord: { messageId: 'msg-1' },
        ...promptOverrides,
      },
    };
  }

  test('sends includeTargetDelivery on the first backend call', async () => {
    const events: string[] = [];
    const { service, mutation } = createService({ success: true, newTaskId: null }, events);

    await service.handoff({ ...args, targetRole: 'user' });

    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      targetRole: 'user',
      includeTargetDelivery: true,
      convexUrl: 'http://dev.test:3210',
    });
  });

  test('drops client-supplied daemon-owned handoff fields', async () => {
    const events: string[] = [];
    const { service, mutation } = createService({ success: true, newTaskId: null }, events);
    const clientArgs = {
      ...args,
      targetRole: 'user',
      includeTargetDelivery: false,
      convexUrl: 'http://attacker.test:3210',
      targetDelivery: { task: { taskId: 'task-forged' }, prompt: { fullCliOutput: 'forged' } },
    } as Parameters<typeof service.handoff>[0];

    await service.handoff(clientArgs);

    const committed = mutation.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(committed).toMatchObject({
      includeTargetDelivery: true,
      convexUrl: 'http://dev.test:3210',
    });
    expect(committed).not.toHaveProperty('targetDelivery');
  });

  test('stages a validated targetDelivery and skips loadAssignedTaskForAction', async () => {
    const events: string[] = [];
    const { service, mutation, loadAssignedTaskForAction, recordHandoffOutcome, snapshots } =
      createService(
        {
          success: true,
          newTaskId: 'task-next',
          targetDelivery: targetDelivery(),
        },
        events
      );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'task-service']);
    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(recordHandoffOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'planner',
        targetRole: 'builder',
        taskIds: ['task-before'],
        nextTask: expect.objectContaining({
          taskId: 'task-next',
          taskContent: 'next task',
          agentConfig: { role: 'builder', machineId: 'machine-1' },
        }),
      })
    );
    expect(
      snapshots.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-next' })?.prompt
    ).toEqual({
      fullCliOutput: 'STAGED PROMPT',
      promptRecord: { messageId: 'msg-1' },
    });
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({ includeTargetDelivery: true });
  });

  test('stages a task envelope that matches the shared contract', async () => {
    const events: string[] = [];
    const taskEnvelope = {
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'new',
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    };
    const { service, snapshots } = createService(
      {
        success: true,
        newTaskId: 'task-next',
        targetDelivery: targetDelivery({ taskEnvelope }),
      },
      events
    );

    await service.handoff(args);

    expect(
      snapshots.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-next' })?.task
        .taskEnvelope
    ).toEqual(taskEnvelope);
  });

  test('falls back to the existing query when targetDelivery is absent', async () => {
    const events: string[] = [];
    const { service, loadAssignedTaskForAction, recordHandoffOutcome, snapshots } = createService(
      { success: true, newTaskId: 'task-next' },
      events
    );

    await service.handoff(args);

    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-next',
    });
    expect(recordHandoffOutcome).toHaveBeenCalledWith(expect.objectContaining({ nextTask }));
    expect(
      snapshots.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-next' })
    ).toBeUndefined();
  });

  test.each([
    [
      'foreign machine',
      { task: targetDeliveryTask({ agentConfig: { role: 'builder', machineId: 'machine-2' } }) },
    ],
    ['wrong chatroom', { task: targetDeliveryTask({ chatroomId: 'room-2' }) }],
    [
      'wrong role',
      { task: targetDeliveryTask({ agentConfig: { role: 'reviewer', machineId: 'machine-1' } }) },
    ],
    ['wrong assigned role', { task: targetDeliveryTask({ assignedTo: 'reviewer' }) }],
    ['terminal status', { task: targetDeliveryTask({ status: 'completed' }) }],
    [
      'unknown envelope phase',
      {
        task: targetDeliveryTask({
          taskEnvelope: {
            version: 1,
            conversationMode: 'code',
            sessionPolicy: 'new',
            handoffWorkflow: { preset: 'team', phase: 'archived' },
          },
        }),
      },
    ],
    [
      'retired enhanced conversation mode',
      {
        task: targetDeliveryTask({
          taskEnvelope: {
            version: 1,
            conversationMode: 'code:enhanced',
            sessionPolicy: 'new',
            handoffWorkflow: { preset: 'team', phase: 'entry' },
          },
        }),
      },
    ],
    ['invalid prompt shape', { prompt: { fullCliOutput: 123 } }],
    ['missing prompt', { prompt: undefined }],
    ['malformed payload', 'not-an-object'],
  ])('ignores an invalid payload: %s', async (_label, override) => {
    const events: string[] = [];
    const payload =
      typeof override === 'string'
        ? override
        : {
            ...targetDelivery(),
            ...override,
          };
    const { service, loadAssignedTaskForAction, snapshots } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: payload },
      events
    );

    await service.handoff(args);

    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-next',
    });
    expect(
      snapshots.get({ chatroomId: 'room-1', role: 'builder', taskId: 'task-next' })
    ).toBeUndefined();
  });

  test('ignores a payload for a different task than result.newTaskId', async () => {
    const events: string[] = [];
    const { service, loadAssignedTaskForAction } = createService(
      {
        success: true,
        newTaskId: 'task-other',
        targetDelivery: targetDelivery({ taskId: 'task-next' }),
      },
      events
    );

    await service.handoff(args);

    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-other',
    });
  });

  test('does not send the local wake when the flag is off', async () => {
    const events: string[] = [];
    const { service, notifyHandoffCommitted } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: targetDelivery() },
      events
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'task-service']);
    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
  });

  test('notifies the target role after recording a staged handoff when the flag is on', async () => {
    const events: string[] = [];
    const { service, notifyHandoffCommitted, logs } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: targetDelivery() },
      events,
      { localHandoffWake: true }
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'task-service', 'local-wake']);
    expect(notifyHandoffCommitted).toHaveBeenCalledWith({
      task: expect.objectContaining({
        taskId: 'task-next',
        chatroomId: 'room-1',
        agentConfig: { role: 'builder', machineId: 'machine-1' },
      }),
    });
    await vi.waitFor(() =>
      expect(logs).toContain(
        '[CliGateway:local-wake delivered=task-next chatroom=room-1 role=builder task=task-next]'
      )
    );
  });

  test('logs a skipped local wake outcome without claiming delivery', async () => {
    const events: string[] = [];
    const { service, logs } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: targetDelivery() },
      events,
      {
        localHandoffWake: true,
        notifyHandoffCommitted: async () => ({ status: 'skipped', reason: 'role_not_active' }),
      }
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    await vi.waitFor(() =>
      expect(logs).toContain(
        '[CliGateway:local-wake skipped=role_not_active chatroom=room-1 role=builder task=task-next]'
      )
    );
  });

  test('resolves the handoff without waiting for a slow local wake listener', async () => {
    const events: string[] = [];
    let releaseWake!: () => void;
    const { service, logs } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: targetDelivery() },
      events,
      {
        localHandoffWake: true,
        notifyHandoffCommitted: () =>
          new Promise<HandoffWakeOutcome>((resolve) => {
            releaseWake = () => resolve({ status: 'delivered', deliveredTaskIds: ['task-next'] });
          }),
      }
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'task-service', 'local-wake']);
    expect(logs.some((line) => line.includes('local-wake delivered='))).toBe(false);
    releaseWake();
    await vi.waitFor(() =>
      expect(logs).toContain(
        '[CliGateway:local-wake delivered=task-next chatroom=room-1 role=builder task=task-next]'
      )
    );
  });

  test('does not send the local wake without a staged snapshot', async () => {
    const events: string[] = [];
    const { service, notifyHandoffCommitted } = createService(
      { success: true, newTaskId: 'task-next' },
      events,
      { localHandoffWake: true }
    );

    await service.handoff(args);

    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
  });

  test.each([
    [
      'foreign machine',
      { task: targetDeliveryTask({ agentConfig: { role: 'builder', machineId: 'machine-2' } }) },
    ],
    ['terminal status', { task: targetDeliveryTask({ status: 'completed' }) }],
  ])('does not send the local wake for an invalid payload: %s', async (_label, override) => {
    const events: string[] = [];
    const { service, notifyHandoffCommitted } = createService(
      {
        success: true,
        newTaskId: 'task-next',
        targetDelivery: { ...targetDelivery(), ...override },
      },
      events,
      { localHandoffWake: true }
    );

    await service.handoff(args);

    expect(events).toEqual(['backend', 'load', 'task-service']);
    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
  });

  test('keeps the handoff successful when the local wake listener fails', async () => {
    const events: string[] = [];
    const { service, recordHandoffOutcome, logs } = createService(
      { success: true, newTaskId: 'task-next', targetDelivery: targetDelivery() },
      events,
      {
        localHandoffWake: true,
        notifyHandoffCommitted: async () => {
          throw new Error('listener failed');
        },
      }
    );

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'task-service', 'local-wake']);
    expect(recordHandoffOutcome).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(logs).toContain(
        '[CliGateway:local-wake failure chatroom=room-1 role=builder error=listener failed]'
      )
    );
  });

  test('does not send the local wake when recording the handoff outcome fails', async () => {
    const logs: string[] = [];
    const notifyHandoffCommitted = vi.fn(async (): Promise<HandoffWakeOutcome> => ({
      status: 'delivered',
      deliveredTaskIds: ['task-next'],
    }));
    const recordHandoffOutcome = vi
      .fn()
      .mockRejectedValueOnce(new Error('sqlite unavailable'))
      .mockResolvedValueOnce(undefined);
    const service = createCliGatewayService({
      backend: {
        mutation: vi.fn(async () => ({
          success: true,
          newTaskId: 'task-next',
          targetDelivery: targetDelivery(),
        })),
      } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      localHandoffWake: true,
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome,
        notifyHandoffCommitted,
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
    });

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
    expect(recordHandoffOutcome).toHaveBeenCalledTimes(2);
    expect(logs).toContain(
      '[CliGateway:post-commit sync failure chatroom=room-1 error=sqlite unavailable]'
    );
  });

  test('retries without includeTargetDelivery when an older backend rejects the flag', async () => {
    const rejection =
      'ArgumentValidationError: Object contains extra field `includeTargetDelivery` that is not in the validator.';
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error(rejection))
      .mockResolvedValueOnce({ success: true, newTaskId: 'task-next' });
    const logs: string[] = [];
    const loadAssignedTaskForAction = vi.fn(async () => ({
      kind: 'found' as const,
      task: nextTask,
    }));
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction,
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => ({ harness: 'claude-sdk', model: 'm' }),
      log: (line) => logs.push(line),
    });

    await expect(service.handoff(args)).resolves.toMatchObject({ success: true });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      includeTargetDelivery: true,
      senderAgent: { harness: 'claude-sdk', model: 'm' },
    });
    expect(mutation.mock.calls[1]?.[1]).toMatchObject({
      senderAgent: { harness: 'claude-sdk', model: 'm' },
    });
    expect(mutation.mock.calls[1]?.[1]).not.toHaveProperty('includeTargetDelivery');
    expect(loadAssignedTaskForAction).toHaveBeenCalledOnce();
    expect(logs).toContain(
      `[CliGateway:target-delivery fallback chatroom=room-1 role=planner error=${rejection}]`
    );
  });

  test('retries without convexUrl when an older backend rejects the field', async () => {
    const rejection =
      'ArgumentValidationError: Object contains extra field `convexUrl` that is not in the validator.';
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error(rejection))
      .mockResolvedValueOnce({ success: true, newTaskId: null });
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      success: true,
    });

    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({ convexUrl: 'http://dev.test:3210' });
    expect(mutation.mock.calls[1]?.[1]).not.toHaveProperty('convexUrl');
    expect(mutation.mock.calls[1]?.[1]).toMatchObject({ includeTargetDelivery: true });
    expect(logs).toContain(
      `[CliGateway:convex-url fallback chatroom=room-1 role=planner error=${rejection}]`
    );
  });

  test('preserves senderAgent retry and drops both unknown fields when an older backend rejects both', async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'ArgumentValidationError: Object contains extra field `includeTargetDelivery` that is not in the validator.'
        )
      )
      .mockRejectedValueOnce(
        new Error(
          'ArgumentValidationError: Object contains extra field `senderAgent` that is not in the validator.'
        )
      )
      .mockResolvedValueOnce({ success: true, newTaskId: null });
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: { mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: vi.fn(() => ({ kind: 'missing' as const })),
        loadAssignedTaskForAction: vi.fn(),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => ({ harness: 'claude-sdk', model: 'm' }),
      log: (line) => logs.push(line),
    });

    await expect(service.handoff({ ...args, targetRole: 'user' })).resolves.toMatchObject({
      success: true,
    });

    expect(mutation).toHaveBeenCalledTimes(3);
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      includeTargetDelivery: true,
      senderAgent: { harness: 'claude-sdk', model: 'm' },
    });
    expect(mutation.mock.calls[1]?.[1]).toMatchObject({
      senderAgent: { harness: 'claude-sdk', model: 'm' },
    });
    expect(mutation.mock.calls[1]?.[1]).not.toHaveProperty('includeTargetDelivery');
    expect(mutation.mock.calls[2]?.[1]).not.toHaveProperty('includeTargetDelivery');
    expect(mutation.mock.calls[2]?.[1]).not.toHaveProperty('senderAgent');
    expect(logs.some((line) => line.includes('target-delivery fallback'))).toBe(true);
    expect(logs.some((line) => line.includes('sender-agent fallback'))).toBe(true);
  });
});

describe('CLI gateway task read', () => {
  const request = {
    sessionId: 'session-1',
    chatroomId: 'room-1',
    role: 'builder',
    taskId: 'task-1',
  };
  const view = {
    taskId: 'task-1',
    status: 'acknowledged',
    content: 'Task content',
    attachedBacklogItems: [{ id: 'item-1', content: 'Backlog', status: 'pending' }],
  };

  function createTaskReadService(
    options: {
      query?: ReturnType<typeof vi.fn>;
      startTask?: ReturnType<typeof vi.fn>;
      logStore?: { append: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn> };
    } = {}
  ) {
    const query = options.query ?? vi.fn(async () => view);
    const mutation = vi.fn(async () => {
      throw new Error('no backend mutation expected for task read');
    });
    const startTask =
      options.startTask ??
      vi.fn(() => ({
        kind: 'started' as const,
        projection: { taskId: 'task-1', status: 'in_progress' },
      }));
    const logs: string[] = [];
    const service = createCliGatewayService({
      backend: { query, mutation } as never,
      port: 18765,
      machineId: 'machine-1',
      convexUrl: 'http://dev.test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask: startTask as never,
        loadAssignedTaskForAction: vi.fn(async () => ({ kind: 'missing' as const })),
        recordHandoffOutcome: vi.fn(async () => undefined),
      },
      resolveSenderAgent: () => undefined,
      log: (line) => logs.push(line),
      ...(options.logStore ? { logStore: options.logStore as never } : {}),
    });
    return { service, query, mutation, startTask, logs };
  }

  test('reads the view through getTaskReadView and starts the task locally without readTask', async () => {
    const { service, query, mutation, startTask, logs } = createTaskReadService();

    await expect(service.taskRead(request)).resolves.toEqual({
      ...view,
      status: 'in_progress',
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual({
      sessionId: 'session-1',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    expect(mutation).not.toHaveBeenCalled();
    const callName = getFunctionName((query.mock.calls[0]?.[0] ?? {}) as never);
    expect(callName).toBe(getFunctionName(api.tasks.getTaskReadView));
    expect(callName).not.toBe(getFunctionName(api.tasks.readTask));
    expect(startTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    expect(logs).toEqual([
      '[CliGateway:request task-read chatroom=room-1 role=builder task=task-1]',
      '[CliGateway:task-service start chatroom=room-1 role=builder task=task-1 outcome=started]',
    ]);
  });

  test('keeps the task in_progress when the local store reports already-started', async () => {
    const startTask = vi.fn(() => ({ kind: 'already-started' as const }));
    const { service, startTask: start } = createTaskReadService({ startTask });

    const first = await service.taskRead(request);
    const second = await service.taskRead(request);

    expect(first.status).toBe('in_progress');
    expect(second.status).toBe('in_progress');
    expect(start).toHaveBeenCalledTimes(2);
  });

  test('rejects a backend view that breaks the task-read contract without starting the task', async () => {
    const query = vi.fn(async () => ({
      taskId: 'task-1',
      status: 'unknown-status',
      content: 'Task content',
    }));
    const startTask = vi.fn(() => ({ kind: 'started' as const }));
    const { service, logs } = createTaskReadService({ query, startTask });

    await expect(service.taskRead(request)).rejects.toThrow('Invalid cli.taskRead result: status:');
    expect(startTask).not.toHaveBeenCalled();
    expect(
      logs.some((line) =>
        line.startsWith('[CliGateway:task-read failure=Invalid cli.taskRead result: status:')
      )
    ).toBe(true);
  });

  test('keeps the backend view status when the local store has no matching task', async () => {
    const startTask = vi.fn(() => ({ kind: 'missing' as const }));
    const { service } = createTaskReadService({ startTask });

    await expect(service.taskRead(request)).resolves.toEqual(view);
  });

  test('logs and rethrows a backend read failure without starting the task', async () => {
    const error = new Error('Task not found');
    const query = vi.fn(async () => {
      throw error;
    });
    const startTask = vi.fn(() => ({ kind: 'started' as const }));
    const { service, logs } = createTaskReadService({ query, startTask });

    await expect(service.taskRead(request)).rejects.toBe(error);
    expect(startTask).not.toHaveBeenCalled();
    expect(logs).toContain('[CliGateway:task-read failure=Task not found]');
  });

  test('persists gateway logs through the log store and lists them in debug state', async () => {
    const persisted: { timestamp: number; message: string }[] = [];
    const logStore = {
      append: vi.fn((entry: { timestamp: number; message: string }) => persisted.push(entry)),
      list: vi.fn(() => [...persisted]),
    };
    const { service } = createTaskReadService({ logStore });

    await service.taskRead(request);

    expect(logStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'request task-read chatroom=room-1 role=builder task=task-1',
      })
    );
    expect(logStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'task-service start chatroom=room-1 role=builder task=task-1 outcome=started',
      })
    );
    expect(service.debugState().logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'request task-read chatroom=room-1 role=builder task=task-1',
        }),
      ])
    );
  });
});
