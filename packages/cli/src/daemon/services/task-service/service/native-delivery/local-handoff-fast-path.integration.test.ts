/**
 * Same-daemon handoff fast-path integration test.
 *
 * Commits through the `messages.handoff` endpoint, stages `targetDelivery` in
 * the shared snapshot store, wakes delivery through the existing task inbox,
 * and asserts the staged task and prompt avoid the post-commit Convex reads
 * while claim and receipt still run. Includes the no-snapshot fallback.
 */

import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../../../../api.js';
import {
  AgentWorkManager,
  createAgentTaskStateService,
} from '../../../agent-process-service/index.js';
import { createCliGatewayService } from '../../../cli-gateway-service/index.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import { createInMemoryTaskHandoffRepository } from '../../infrastructure/repository/task-handoff-repository.js';
import { createTaskService } from '../task-service.js';

const CHATROOM_ID = 'room-fast-path';
const MACHINE_ID = 'machine-fast-path';
const SESSION_ID = 'session-fast-path';
const SENDER_ROLE = 'planner';
const TARGET_ROLE = 'builder';
const TARGET_TASK_ID = 'task-target';
const CONFIG = { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/workspace/test' };
const CONVEX_URL = 'http://test:3210';

const endpoint = (fn: unknown): string => getFunctionName(fn as never);

function targetTaskDoc(now: number) {
  return {
    taskId: TARGET_TASK_ID,
    chatroomId: CHATROOM_ID,
    status: 'pending' as 'pending' | 'acknowledged' | 'in_progress' | 'completed',
    assignedTo: TARGET_ROLE,
    updatedAt: now,
    createdAt: now,
    agentConfig: { role: TARGET_ROLE, machineId: MACHINE_ID },
    assignee: { type: 'permanent' },
    taskContent: 'Target task body',
  };
}

function createHarness(options: {
  includeTargetDelivery: boolean;
  localHandoffWake?: boolean;
  initialSlot?: 'running' | 'absent';
  initialConfigState?: 'ready' | 'syncing';
  /** Optional barrier for deterministic concurrent-wake handler tests. */
  loadBarrier?: Promise<void>;
  onLoadWait?: () => void;
}) {
  const snapshots = createInMemoryTaskDeliverySnapshotStore();
  const now = Date.now();
  let taskDoc = targetTaskDoc(now);
  const inboxEvents: unknown[] = [];
  const order: string[] = [];
  let injectedPrompt = '';
  let resumeCalls = 0;
  let getAssignedTaskCalls = 0;
  let getTaskDeliveryPromptCalls = 0;
  let claimCalls = 0;
  let receiptCalls = 0;
  let markProcessedCalls = 0;
  let handoffIncludeTargetDelivery: unknown;
  let handoffConvexUrl: unknown;
  let handoffCalls = 0;
  let configState: 'ready' | 'syncing' = options.initialConfigState ?? 'ready';
  const logs: string[] = [];
  const runningSlot = {
    state: 'running',
    pid: 4242,
    harnessSessionId: 'harness-1',
    nativeTurnPhase: 'idle',
  };
  let slot: typeof runningSlot | undefined =
    options.initialSlot === 'absent' ? undefined : runningSlot;

  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = endpoint(fn);
      if (name === endpoint(api.messages.handoff)) {
        handoffCalls += 1;
        handoffIncludeTargetDelivery = args.includeTargetDelivery;
        handoffConvexUrl = args.convexUrl;
        inboxEvents.push({
          _id: 'event-target',
          machineId: MACHINE_ID,
          chatroomId: CHATROOM_ID,
          taskId: TARGET_TASK_ID,
          role: TARGET_ROLE,
          assignee: { type: 'permanent' },
          eventType: 'task_updated',
          status: 'pending',
          createdAt: now + 1,
          task: {
            taskId: TARGET_TASK_ID,
            chatroomId: CHATROOM_ID,
            status: 'pending',
            assignedTo: TARGET_ROLE,
            createdAt: now,
            updatedAt: now,
          },
        });
        return {
          success: true,
          error: null,
          messageId: 'msg-handoff',
          completedTaskIds: ['task-sender'],
          newTaskId: TARGET_TASK_ID,
          promotedTaskId: null,
          supportsNativeIntegration: true,
          attachmentsDiscarded: false,
          ...(options.includeTargetDelivery
            ? {
                targetDelivery: {
                  task: taskDoc,
                  prompt: {
                    fullCliOutput: 'STAGED DELIVERY PROMPT task-target',
                    promptRecord: { messageId: 'msg-handoff' },
                  },
                },
              }
            : {}),
        };
      }
      if (name === endpoint(api.tasks.claimTask)) {
        claimCalls += 1;
        order.push('claim');
        // Match the backend claim transition: pending becomes acknowledged with a new revision.
        if (taskDoc.status === 'pending') {
          taskDoc = { ...taskDoc, status: 'acknowledged', updatedAt: now + 2 };
        }
        return undefined;
      }
      if (name === endpoint(api.taskDeliveryReceipts.record)) {
        receiptCalls += 1;
        order.push('receipt');
        return undefined;
      }
      if (name === endpoint(api.promptRecords.writeDeliveredPrompt)) {
        order.push('observation');
        return undefined;
      }
      if (name === endpoint(api.chatroomWorkspaceTaskInbox.markProcessed)) {
        markProcessedCalls += 1;
        return { processed: true };
      }
      return { cleared: true, recorded: true, processed: true, marked: true };
    }),
    query: vi.fn(async (fn: unknown, _args: Record<string, unknown>) => {
      const name = endpoint(fn);
      if (name === endpoint(api.chatroomWorkspaceTaskInbox.listPending)) {
        return inboxEvents;
      }
      if (name === endpoint(api.daemon.taskStatus.listActive)) return [taskDoc];
      if (name === endpoint(api.machines.getAssignedTaskForAction)) {
        getAssignedTaskCalls += 1;
        return taskDoc;
      }
      if (name === endpoint(api.messages.getTaskDeliveryPrompt)) {
        getTaskDeliveryPromptCalls += 1;
        return {
          fullCliOutput: 'CONVEX DELIVERY PROMPT task-target',
          promptRecord: { messageId: 'msg-handoff' },
        };
      }
      return [];
    }),
  };

  const taskService = createTaskService({
    sessionId: SESSION_ID,
    machineId: MACHINE_ID,
    convexUrl: 'http://test:3210',
    backend: backend as never,
    configurationService: { get: () => CONFIG, state: () => configState } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    snapshots,
    lifecycleOutbox: { enqueue: vi.fn(async () => ({ success: true })) },
  });
  const taskServiceForWorkManager = options.loadBarrier
    ? {
        ...taskService,
        loadAssignedTaskForAction: async (
          args: Parameters<typeof taskService.loadAssignedTaskForAction>[0]
        ) => {
          options.onLoadWait?.();
          await options.loadBarrier;
          return taskService.loadAssignedTaskForAction(args);
        },
      }
    : taskService;
  const workManager = new AgentWorkManager({
    configurationService: { get: () => CONFIG, state: () => configState } as never,
    agentMgr: {
      getSlot: () => slot,
      isStopRequested: () => false,
      resumeTurnForSlot: (args: { prompt: string; onAcceptedDelivery?: (o: unknown) => void }) =>
        Effect.promise(async () => {
          resumeCalls += 1;
          injectedPrompt = args.prompt;
          order.push('resume');
          args.onAcceptedDelivery?.({ text: args.prompt, observedAt: 1 });
        }),
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
    } as never,
    runSerializedForAgent: vi.fn() as never,
    acquireNativeDeliverySlot: vi.fn(async () => ({
      state: 'running',
      pid: 4242,
      harnessSessionId: 'harness-1',
    })) as never,
    sessionDeps: {
      sessionId: SESSION_ID,
      machineId: MACHINE_ID,
      convexUrl: 'http://test:3210',
      backend: backend as never,
    },
    machineId: MACHINE_ID,
    taskInboxState: taskService.taskInboxState,
    agentTaskState: createAgentTaskStateService(),
    lifecycleOutbox: { enqueue: async () => undefined },
    resetProcessScope: async () => undefined,
    taskService: taskServiceForWorkManager,
    snapshots,
  });
  const gateway = createCliGatewayService({
    backend: backend as never,
    port: 18765,
    machineId: MACHINE_ID,
    convexUrl: CONVEX_URL,
    snapshots,
    taskService,
    localHandoffWake: options.localHandoffWake,
    resolveSenderAgent: () => undefined,
    log: (line) => logs.push(line),
  });

  return {
    backend,
    taskService,
    workManager,
    gateway,
    snapshots,
    logs,
    order,
    setSlotPresent(present: boolean) {
      slot = present ? runningSlot : undefined;
    },
    setConfigState(state: 'ready' | 'syncing') {
      configState = state;
    },
    stats: () => ({
      injectedPrompt,
      resumeCalls,
      getAssignedTaskCalls,
      getTaskDeliveryPromptCalls,
      claimCalls,
      receiptCalls,
      markProcessedCalls,
      handoffCalls,
      handoffIncludeTargetDelivery,
      handoffConvexUrl,
    }),
    async stop() {
      await workManager.disposeAndDrain();
      taskService.stopTaskInbox();
    },
  };
}

describe('same-daemon handoff delivery fast path', () => {
  test('delivers using the staged task and prompt with zero post-commit task or prompt reads', async () => {
    const harness = createHarness({ includeTargetDelivery: true });
    try {
      const result = await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      expect(result.success).toBe(true);
      expect(harness.stats().handoffIncludeTargetDelivery).toBe(true);
      expect(harness.stats().handoffConvexUrl).toBe(CONVEX_URL);

      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      expect(harness.stats()).toMatchObject({
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        resumeCalls: 1,
      });
      expect(harness.stats().injectedPrompt).toContain('STAGED DELIVERY PROMPT task-target');
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
      expect(harness.snapshots.stats()).toMatchObject({ size: 0 });
    } finally {
      await harness.stop();
    }
  });

  test('falls back to the existing Convex reads when targetDelivery is absent', async () => {
    const harness = createHarness({ includeTargetDelivery: false });
    try {
      const result = await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      expect(result.success).toBe(true);

      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      expect(harness.stats()).toMatchObject({
        getTaskDeliveryPromptCalls: 1,
        claimCalls: 1,
        receiptCalls: 1,
        resumeCalls: 1,
      });
      expect(harness.stats().getAssignedTaskCalls).toBeGreaterThan(0);
      expect(harness.stats().injectedPrompt).toContain('CONVEX DELIVERY PROMPT task-target');
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    } finally {
      await harness.stop();
    }
  });
  test('P2 end-to-end: local wake injects once and the later inbox event does not inject again', async () => {
    const harness = createHarness({ includeTargetDelivery: true, localHandoffWake: true });
    try {
      const result = await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      expect(result.success).toBe(true);

      // The local wake completes in the background before the inbox subscription starts.
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));
      expect(harness.logs).toContain(
        '[CliGateway:local-wake delivered=task-target chatroom=room-fast-path role=builder task=task-target]'
      );
      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 0,
      });
      expect(harness.stats().injectedPrompt).toContain('STAGED DELIVERY PROMPT task-target');

      // The later inbox event is acknowledged unchanged and does not inject again.
      await harness.taskService.startTaskInbox();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
      expect(harness.snapshots.stats()).toMatchObject({ size: 0 });
    } finally {
      await harness.stop();
    }
  });

  test('late inbox event after the delivered turn ends and clears agentTaskState still injects once', async () => {
    const harness = createHarness({ includeTargetDelivery: true, localHandoffWake: true });
    try {
      const result = await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      expect(result.success).toBe(true);
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));
      expect(harness.stats()).toMatchObject({
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 0,
      });

      // The delivered turn ends before the delayed inbox event is processed. The
      // inbox task still reads pending, but the backend revision has moved past it.
      harness.workManager.agentTaskState.clear({ chatroomId: CHATROOM_ID, role: TARGET_ROLE });
      expect(
        harness.taskService
          .listTasksForRole(CHATROOM_ID, TARGET_ROLE)
          .find((task) => task.taskId === TARGET_TASK_ID)?.status
      ).toBe('pending');

      await harness.taskService.startTaskInbox();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    } finally {
      await harness.stop();
    }
  });

  test('P2 off: no local wake occurs and the existing inbox path delivers unchanged', async () => {
    const harness = createHarness({ includeTargetDelivery: true });
    try {
      const result = await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      expect(result.success).toBe(true);

      expect(harness.logs.some((line) => line.includes('local-wake'))).toBe(false);
      expect(harness.stats()).toMatchObject({
        resumeCalls: 0,
        claimCalls: 0,
        receiptCalls: 0,
        markProcessedCalls: 0,
      });
      expect(harness.snapshots.stats()).toMatchObject({ size: 1 });

      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.stats().injectedPrompt).toContain('STAGED DELIVERY PROMPT task-target');
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
      expect(harness.snapshots.stats()).toMatchObject({ size: 0 });
    } finally {
      await harness.stop();
    }
  });

  test('local wake with no running agent delivers nothing early and leaves the inbox fallback intact', async () => {
    const harness = createHarness({
      includeTargetDelivery: true,
      localHandoffWake: true,
      initialSlot: 'absent',
    });
    try {
      await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      await vi.waitFor(() =>
        expect(harness.logs).toContain(
          '[CliGateway:local-wake skipped=role_not_active chatroom=room-fast-path role=builder task=task-target]'
        )
      );

      expect(harness.stats()).toMatchObject({
        resumeCalls: 0,
        claimCalls: 0,
        receiptCalls: 0,
        markProcessedCalls: 0,
      });
      expect(harness.snapshots.stats()).toMatchObject({ size: 1 });
      expect(
        harness.taskService
          .listTasksForRole(CHATROOM_ID, TARGET_ROLE)
          .find((task) => task.taskId === TARGET_TASK_ID)?.status
      ).toBe('pending');

      harness.setSlotPresent(true);
      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.stats().injectedPrompt).toContain('STAGED DELIVERY PROMPT task-target');
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    } finally {
      await harness.stop();
    }
  });

  test('local wake with configuration still syncing delivers nothing early and the inbox fallback delivers once', async () => {
    const harness = createHarness({
      includeTargetDelivery: true,
      localHandoffWake: true,
      initialConfigState: 'syncing',
    });
    try {
      await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      await vi.waitFor(() =>
        expect(harness.logs).toContain(
          '[CliGateway:local-wake skipped=not_delivered chatroom=room-fast-path role=builder task=task-target]'
        )
      );

      expect(harness.stats()).toMatchObject({
        resumeCalls: 0,
        claimCalls: 0,
        receiptCalls: 0,
        markProcessedCalls: 0,
      });
      expect(harness.snapshots.stats()).toMatchObject({ size: 1 });

      harness.setConfigState('ready');
      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        getAssignedTaskCalls: 0,
        getTaskDeliveryPromptCalls: 0,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.stats().injectedPrompt).toContain('STAGED DELIVERY PROMPT task-target');
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    } finally {
      await harness.stop();
    }
  });

  test('inbox wake then late local wake injects the task exactly once', async () => {
    const harness = createHarness({ includeTargetDelivery: true });
    try {
      await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      const stagedTask = harness.taskService
        .listTasksForRole(CHATROOM_ID, TARGET_ROLE)
        .find((task) => task.taskId === TARGET_TASK_ID);
      expect(stagedTask).toBeDefined();

      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));

      await harness.taskService.notifyHandoffCommitted({ task: stagedTask! });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    } finally {
      await harness.stop();
    }
  });

  test('concurrent local and inbox wakes inject the task exactly once', async () => {
    let releaseLoads!: () => void;
    const loadBarrier = new Promise<void>((resolve) => {
      releaseLoads = resolve;
    });
    let waitingLoads = 0;
    const harness = createHarness({
      includeTargetDelivery: true,
      loadBarrier,
      onLoadWait: () => {
        waitingLoads += 1;
      },
    });
    try {
      await harness.gateway.handoff({
        sessionId: SESSION_ID,
        chatroomId: CHATROOM_ID,
        senderRole: SENDER_ROLE,
        targetRole: TARGET_ROLE,
        content: 'handoff content',
      });
      const stagedTask = harness.taskService
        .listTasksForRole(CHATROOM_ID, TARGET_ROLE)
        .find((task) => task.taskId === TARGET_TASK_ID);
      expect(stagedTask).toBeDefined();

      const localWake = harness.taskService.notifyHandoffCommitted({ task: stagedTask! });
      const inboxWake = harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(waitingLoads).toBe(2));
      releaseLoads();
      await Promise.all([localWake, inboxWake]);
      await vi.waitFor(() => expect(harness.stats().resumeCalls).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(harness.stats()).toMatchObject({
        resumeCalls: 1,
        claimCalls: 1,
        receiptCalls: 1,
        markProcessedCalls: 1,
      });
      expect(harness.order).toEqual(['claim', 'receipt', 'resume', 'observation']);
      expect(harness.snapshots.stats()).toMatchObject({ size: 0 });
    } finally {
      releaseLoads();
      await harness.stop();
    }
  });
});
