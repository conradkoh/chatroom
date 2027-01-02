/**
 * Regression: a status-feed snapshot that is older than the daemon's own local
 * task revision must not delete the local task row.
 *
 * Scenario replayed from chatroom jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2:
 *  1. The pending task is seeded into the local mirror.
 *  2. The daemon claims it locally (`acknowledged` at the claim revision) and
 *     the claim projection lands on the backend.
 *  3. A snapshot reconcile returns the feed row it read before the projection
 *     landed (still `pending` at the pre-claim revision).
 *  4. The task service keeps the newer local row (monotonic markStatus) but
 *     still emits `feed-changed` with the older feed row.
 *  5. AgentWorkManager.hydrateAuthoritativeTask compares the backend row
 *     against the notification revision, calls the newer backend row "stale",
 *     and deletes the local row through forgetStaleTask.
 *
 * On master the local row is gone after step 5, so `startTask` returns
 * `missing`, the handoff completes no sender task, and the backend task stays
 * `acknowledged` forever.
 */

import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../../../../api.js';
import {
  AgentWorkManager,
  createAgentTaskStateService,
} from '../../../agent-process-service/index.js';
import { createInMemoryTaskHandoffRepository } from '../../infrastructure/repository/task-handoff/index.js';
import { createTaskService } from '../task-service.js';

const CHATROOM = 'jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2';
const ROLE = 'coordinator';
const MACHINE = 'machine-1';
const TASK_ID = 'md7e53rz9yt7020kdqxyt8e4d18mmk61';
const CONFIG = { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test/workspace' };
const T0 = 1_700_000_000_000;

const endpoint = (fn: unknown): string => getFunctionName(fn as never);
const LIST_ACTIVE = endpoint(api.daemon.taskStatus.listActive);
const GET_ASSIGNED = endpoint(api.machines.getAssignedTaskForAction);
const APPLY_PROJECTION = endpoint(api.daemon.taskProjection.apply);

type Row = {
  taskId: string;
  chatroomId: string;
  status: 'pending' | 'acknowledged' | 'in_progress' | 'completed';
  assignedTo: string;
  updatedAt: number;
  createdAt: number;
  agentConfig: { role: string; machineId: string };
  assignee: { type: 'permanent' };
};

function row(status: Row['status'], updatedAt: number): Row {
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM,
    status,
    assignedTo: ROLE,
    updatedAt,
    createdAt: T0,
    agentConfig: { role: ROLE, machineId: MACHINE },
    assignee: { type: 'permanent' },
  };
}

function createFakeAgents() {
  const slot = {
    state: 'running' as const,
    pid: 101,
    harnessSessionId: 'sess-1',
    harness: CONFIG.agentHarness,
    model: CONFIG.model,
    workingDir: CONFIG.workingDir,
    nativeTurnPhase: 'idle' as const,
  };
  const prompts: string[] = [];
  const agentMgr = {
    getSlot: () => slot,
    isStopRequested: () => false,
    resumeTurnForSlot: (args: { prompt: string }) =>
      Effect.promise(async () => {
        prompts.push(args.prompt);
      }),
    subscribeAgentStarted: () => () => undefined,
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentSessionLost: () => () => undefined,
    subscribeAgentTurnProgress: () => () => undefined,
    subscribeAgentPresenceChanged: () => () => undefined,
    listAllSlots: () => [],
  };
  return { agentMgr, prompts };
}

describe('status-feed reconcile stale revision', () => {
  test('a feed snapshot older than the local claim keeps the local task row', async () => {
    // Backend rows: the task row (`chatroom_tasks`) and the feed row
    // (`chatroom_activeTaskHeaders`) start pending at T0.
    let taskRow: Row = row('pending', T0);

    // The snapshot reconcile of a task create/revision change is read before the
    // claim projection lands: it still reports the pending row at T0.
    const staleFeedRow = row('pending', T0);

    const backend = {
      mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
        if (endpoint(fn) === APPLY_PROJECTION) {
          const facts =
            (args.facts as {
              status: Row['status'];
              updatedAt: number;
            }[]) ?? [];
          for (const fact of facts) {
            taskRow = { ...taskRow, status: fact.status, updatedAt: fact.updatedAt };
          }
          return { results: facts.map(() => 'applied') };
        }
        return { cleared: true, recorded: true, marked: true, processed: true };
      }),
      query: vi.fn(async (fn: unknown) => {
        if (endpoint(fn) === LIST_ACTIVE) return [staleFeedRow];
        if (endpoint(fn) === GET_ASSIGNED) {
          return { ...taskRow, taskContent: 'Task body', startInNewSession: false };
        }
        return [];
      }),
    };

    const clock = T0 + 500;
    const taskService = createTaskService({
      sessionId: 'session-1',
      machineId: MACHINE,
      convexUrl: 'http://test:3210',
      configurationService: { get: () => CONFIG } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      backend: { mutation: backend.mutation as never, query: backend.query as never },
      now: () => clock,
    } as never);
    // Seed the pending row into the local mirror, as a daemon start does.
    (taskService.taskInboxState as unknown as { upsert(tasks: unknown[]): void }).upsert([
      row('pending', T0),
    ]);

    const agents = createFakeAgents();
    const manager = new AgentWorkManager({
      configurationService: { get: () => CONFIG } as never,
      agentMgr: agents.agentMgr as never,
      runSerializedForAgent: vi.fn(async () => undefined) as never,
      acquireNativeDeliverySlot: async () => agents.agentMgr.getSlot(),
      sessionDeps: {
        sessionId: 'session-1',
        convexUrl: 'http://test:3210',
        machineId: MACHINE,
        backend,
      } as never,
      machineId: MACHINE,
      taskInboxState: taskService.taskInboxState,
      agentTaskState: createAgentTaskStateService(),
      lifecycleOutbox: { enqueue: async () => undefined },
      resetProcessScope: async () => undefined,
      taskService,
    });

    // The feed notification is delivered fire-and-forget from the reconcile.
    // Record each handler outcome so the test awaits that work deterministically.
    const feedHandled: Promise<unknown>[] = [];
    const originalHandle = manager.handleTaskServiceNotification.bind(manager);
    const handleSpy = vi
      .spyOn(manager, 'handleTaskServiceNotification')
      .mockImplementation((notification) => {
        const outcome = originalHandle(notification);
        if (notification.kind === 'feed-changed') feedHandled.push(outcome);
        return outcome;
      });

    // The daemon claims the task locally; its projection lands on the backend.
    taskService.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await taskService.flushTaskProjections();
    expect(taskRow).toMatchObject({ status: 'acknowledged', updatedAt: T0 + 500 });

    // The feed reconcile runs with the snapshot read before that projection.
    await taskService.reconcileTasksFromBackend();
    expect(feedHandled).toHaveLength(1);
    await Promise.all(feedHandled);
    handleSpy.mockRestore();

    // The local row must survive: the notification is stale, not the task.
    const localTasks = taskService.listTasksForRole(CHATROOM, ROLE);
    expect(localTasks).toHaveLength(1);
    expect(localTasks[0]?.taskId).toBe(TASK_ID);

    // Turn progress must queue an `in_progress` fact, not report the row missing.
    const started = taskService.startTask({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect(started.kind).toBe('started');

    // The handoff must complete the sender task, not find nothing to complete.
    expect(taskService.completeActiveTasksForRole({ chatroomId: CHATROOM, role: ROLE })).toEqual([
      TASK_ID,
    ]);
    await taskService.flushTaskProjections();
    expect(taskRow).toMatchObject({ status: 'completed' });

    manager.dispose();
    taskService.stopTaskInbox();
  });
});
