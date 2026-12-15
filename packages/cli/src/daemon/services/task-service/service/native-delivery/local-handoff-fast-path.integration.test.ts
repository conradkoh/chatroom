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

const endpoint = (fn: unknown): string => getFunctionName(fn as never);

function targetTaskDoc(now: number) {
  return {
    taskId: TARGET_TASK_ID,
    chatroomId: CHATROOM_ID,
    status: 'pending',
    assignedTo: TARGET_ROLE,
    updatedAt: now,
    createdAt: now,
    agentConfig: { role: TARGET_ROLE, machineId: MACHINE_ID },
    assignee: { type: 'permanent' },
    taskContent: 'Target task body',
  };
}

function createHarness(options: { includeTargetDelivery: boolean }) {
  const snapshots = createInMemoryTaskDeliverySnapshotStore();
  const now = Date.now();
  const taskDoc = targetTaskDoc(now);
  const inboxEvents: unknown[] = [];
  const order: string[] = [];
  let injectedPrompt = '';
  let resumeCalls = 0;
  let getAssignedTaskCalls = 0;
  let getTaskDeliveryPromptCalls = 0;
  let claimCalls = 0;
  let receiptCalls = 0;
  let handoffIncludeTargetDelivery: unknown;
  let handoffCalls = 0;

  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = endpoint(fn);
      if (name === endpoint(api.messages.handoff)) {
        handoffCalls += 1;
        handoffIncludeTargetDelivery = args.includeTargetDelivery;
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
    configurationService: { get: () => CONFIG } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    snapshots,
  });
  const slot = {
    state: 'running',
    pid: 4242,
    harnessSessionId: 'harness-1',
    nativeTurnPhase: 'idle',
  };
  const workManager = new AgentWorkManager({
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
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
    taskService,
    snapshots,
  });
  const gateway = createCliGatewayService({
    backend: backend as never,
    port: 18765,
    machineId: MACHINE_ID,
    snapshots,
    taskService,
    resolveSenderAgent: () => undefined,
    log: () => undefined,
  });

  return {
    backend,
    taskService,
    workManager,
    gateway,
    snapshots,
    order,
    stats: () => ({
      injectedPrompt,
      resumeCalls,
      getAssignedTaskCalls,
      getTaskDeliveryPromptCalls,
      claimCalls,
      receiptCalls,
      handoffCalls,
      handoffIncludeTargetDelivery,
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
      expect(harness.order.indexOf('claim')).toBeGreaterThanOrEqual(0);
      expect(harness.order.indexOf('receipt')).toBeGreaterThan(harness.order.indexOf('claim'));
      expect(harness.order.indexOf('resume')).toBeGreaterThan(harness.order.indexOf('receipt'));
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
      expect(harness.order.indexOf('receipt')).toBeGreaterThan(harness.order.indexOf('claim'));
      expect(harness.order.indexOf('resume')).toBeGreaterThan(harness.order.indexOf('receipt'));
    } finally {
      await harness.stop();
    }
  });
});
