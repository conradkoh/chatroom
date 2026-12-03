/**
 * Stopped-role wake chain — end-to-end over the real AgentWorkManager and the real TaskService.
 *
 * The chain under test:
 * 1. A handoff creates a task with `assignedTo` set to the target role (backend).
 * 2. The backend schedules `agents.startNonRunningAgentsForChatroom`, which queues an
 *    `agent.requestStart` command for the offline role (backend; covered by the four
 *    tests in `services/backend/convex/messages.spec.ts`).
 * 3. The daemon starts the stopped role; the agent-started event reaches
 *    `AgentWorkManager.handleAgentStarted`.
 * 4. The manager reconciles the role and injects the pending task into the new session,
 *    which claims the task at the backend.
 *
 * Steps 3–4 are what this file observes. Only the agent process manager (a fake with a
 * mutable slot), the backend, and the handoff repository (in-memory) are replaced. The
 * agent process manager fake's serialized start operation is the daemon's start port:
 * it creates the running slot and publishes the agent-started event exactly where the
 * real process manager reports a completed start. The real `startAgent` use case drives
 * that port. No LLM calls. Like the other `*.integration.test.ts` files in this package,
 * it is excluded from the default `vitest run` suite and runs through the integration
 * config: `npx vitest run --config vitest.integration.config.ts <this file>`.
 *
 * Backend stage observed: the task is claimed with `tasks.claimTask`, the backend's
 * pending → acknowledged transition. The later acknowledged → in_progress transition is
 * driven by a turn-progress signal that is outside this file's ports, so it is not
 * asserted here.
 */

import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
import { startAgent } from '../../../../domain/usecase/start-agent.js';
import {
  AgentWorkManager,
  createAgentTaskStateService,
  type AgentStartedEvent,
} from '../../../agent-process-service/index.js';
import { createInMemoryTaskHandoffRepository } from '../../infrastructure/repository/task-handoff-repository.js';
import { createTaskService } from '../task-service.js';

const CHATROOM = 'room-1';
const ROLE = 'verifier';
const MACHINE = 'machine-1';
const TASK_ID = 'task-1';
const TASK_CONTENT = '## Goal\nDo the thing';
const CONFIG = { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test/workspace' };

interface FakeSlot {
  readonly state: 'running';
  readonly pid: number;
  readonly harnessSessionId: string;
  readonly harness: string;
  readonly model: string;
  readonly workingDir: string;
  readonly nativeTurnPhase: 'idle';
}

function makeSlot(pid: number, harnessSessionId: string): FakeSlot {
  return {
    state: 'running',
    pid,
    harnessSessionId,
    harness: CONFIG.agentHarness,
    model: CONFIG.model,
    workingDir: CONFIG.workingDir,
    nativeTurnPhase: 'idle',
  };
}

function makeTask(): AssignedTaskWithContent {
  const now = 1_700_000_000_000;
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: now,
    createdAt: now,
    agentConfig: { role: ROLE, machineId: MACHINE, ...CONFIG },
    taskContent: TASK_CONTENT,
  } as unknown as AssignedTaskWithContent;
}

/**
 * A fake agent process manager whose single slot starts stopped. Its serialized start
 * operation creates the running slot and, like the real process manager, publishes the
 * agent-started event after the serialized section returns.
 */
function createFakeAgents() {
  let pidSeq = 101;
  let sessionSeq = 0;
  let slot: FakeSlot | undefined;
  let startedListener: ((event: AgentStartedEvent) => Promise<unknown>) | undefined;
  const prompts: string[] = [];
  const starts: { reason: string; wantResume: boolean }[] = [];

  const agentMgr = {
    getSlot: () => slot,
    isStopRequested: () => false,
    resumeTurnForSlot: (args: { prompt: string }) =>
      Effect.promise(async () => {
        prompts.push(args.prompt);
      }),
    subscribeAgentStarted: (listener: (event: AgentStartedEvent) => Promise<unknown>) => {
      startedListener = listener;
      return () => {
        startedListener = undefined;
      };
    },
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentSessionLost: () => () => undefined,
    subscribeAgentTurnProgress: () => () => undefined,
  };

  const runSerializedForAgent = async <T>(
    _key: unknown,
    _options: unknown,
    operation: (
      ops: {
        stopAgent: (input: { reason: string; pid?: number }) => Promise<{ success: boolean }>;
        startAgent: (input: {
          reason: string;
          wantResume: boolean;
        }) => Promise<{ success: boolean; pid?: number; error?: string }>;
      },
      context: { signal: AbortSignal }
    ) => Promise<T>
  ): Promise<T> =>
    operation(
      {
        stopAgent: async () => {
          slot = undefined;
          return { success: true };
        },
        startAgent: async (input) => {
          starts.push({ reason: input.reason, wantResume: input.wantResume });
          pidSeq += 1;
          sessionSeq += 1;
          slot = makeSlot(pidSeq, `sess-${sessionSeq}`);
          // The real process manager reports the start after the serialized section
          // returns; the listener is what feeds AgentWorkManager.handleAgentStarted.
          setTimeout(() => {
            void startedListener?.({
              chatroomId: CHATROOM,
              role: ROLE,
              reason: input.reason as never,
            });
          }, 0);
          return { success: true, pid: pidSeq };
        },
      },
      { signal: new AbortController().signal }
    );

  /** The daemon start port: start the stopped role through the serialized operations. */
  const start = (input: { reason: string; wantResume: boolean }) =>
    runSerializedForAgent(
      { chatroomId: CHATROOM, role: ROLE, workingDir: CONFIG.workingDir },
      { timeoutMs: 1_000 },
      (ops) => ops.startAgent(input)
    );

  return { agentMgr, runSerializedForAgent, prompts, starts, current: () => slot, start };
}

function createDaemon() {
  const agents = createFakeAgents();
  const task = makeTask();
  const mutationCalls: { fn: unknown; args: Record<string, unknown> }[] = [];
  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      mutationCalls.push({ fn, args });
      return {
        cleared: true,
        recorded: true,
        processed: true,
        marked: true,
        released: true,
        status: 'pending',
        updatedAt: Date.now(),
      };
    }),
    query: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
      if ('machineId' in args && 'taskId' in args && !('chatroomId' in args)) return task;
      if ('chatroomId' in args && 'taskId' in args) return { fullCliOutput: TASK_CONTENT };
      return [];
    }),
  };
  const handoffRepository = createInMemoryTaskHandoffRepository();
  const taskService = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => CONFIG } as never,
    handoffRepository,
    backend: { mutation: backend.mutation as never, query: backend.query as never },
  } as never);
  // Seed the inbox the way the TaskService's own inbox does; its reader type is read-only.
  (taskService.taskInboxState as unknown as { upsert(tasks: unknown[]): void }).upsert([task]);

  const manager = new AgentWorkManager({
    configurationService: { get: () => CONFIG } as never,
    agentMgr: agents.agentMgr as never,
    runSerializedForAgent: agents.runSerializedForAgent as never,
    acquireNativeDeliverySlot: async () => {
      const current = agents.current();
      return current?.state === 'running' ? current : null;
    },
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
    taskService,
  });

  /**
   * Runs the real startAgent use case with the fake process-manager port. The fake port
   * creates the running slot and publishes the started event, which is what the real
   * daemon does after `agent.requestStart`; this file does not fake the use case itself.
   */
  const startStoppedRole = () =>
    startAgent(
      {
        agentProcessManager: {
          startAgent: async ({ reason, wantResume }) => {
            await agents.start({ reason, wantResume });
          },
        },
        session: {
          sessionId: 'session-1',
          machineId: MACHINE,
          hostname: 'test-host',
          emitAgentStartFailed: async () => undefined,
          registerWorkspace: async () => undefined,
        },
        log: () => undefined,
      },
      {
        commandId: 'command-1',
        chatroomId: CHATROOM,
        role: ROLE,
        agentHarness: CONFIG.agentHarness as never,
        model: CONFIG.model,
        workingDir: CONFIG.workingDir,
        reason: AgentStartReasonCode.USER_START,
        deadline: Date.now() + 60_000,
        wantResume: false,
      }
    );

  return {
    manager,
    agents,
    startStoppedRole,
    injections: () => agents.prompts,
    /** The pending → acknowledged stage: the daemon's claim of the delivered task. */
    claimCalls: () =>
      mutationCalls.filter(({ fn }) => getFunctionName(fn as never) === 'tasks:claimTask'),
    flush: () => new Promise<void>((resolve) => setTimeout(resolve, 30)),
    dispose: () => manager.dispose(),
  };
}

describe('stopped role start after requestStart', () => {
  test('a stopped role with a pending task is started and the task is injected, leaving pending', async () => {
    const d = createDaemon();
    expect(d.agents.current()).toBeUndefined();

    await d.startStoppedRole();

    // The real startAgent use case ran and the fake port brought the slot up with the
    // same reason the backend wake queues (`AgentStartReasonCode.USER_START`).
    expect(d.agents.current()).toBeDefined();
    expect(d.agents.starts).toEqual([{ reason: 'user.start', wantResume: false }]);

    await vi.waitFor(() => expect(d.injections()).toHaveLength(1));
    expect(d.injections()).toEqual([TASK_CONTENT]);

    // The real TaskService claims the delivered task: pending → acknowledged.
    await vi.waitFor(() => expect(d.claimCalls()).toHaveLength(1));
    expect(d.claimCalls()[0]?.args).toEqual(
      expect.objectContaining({
        sessionId: 'session-1',
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
      })
    );

    d.dispose();
  });

  test('without a start event a stopped role receives no injection', async () => {
    const d = createDaemon();
    expect(d.agents.current()).toBeUndefined();

    await d.flush();

    expect(d.agents.starts).toHaveLength(0);
    expect(d.injections()).toHaveLength(0);
    expect(d.claimCalls()).toHaveLength(0);

    d.dispose();
  });
});
