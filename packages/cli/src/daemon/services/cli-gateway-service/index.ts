import type { SenderAgentInput } from '@workspace/backend/src/domain/entities/sender-agent.js';

import { validateTargetDelivery } from './handoff-target-delivery.js';
import { api } from '../../../api.js';
import type { HandoffGatewayOps, HandoffResult } from '../../../commands/handoff/deps.js';
import type { BackendOps } from '../../../infrastructure/deps/index.js';
import type { AssignedTask } from '../../domain/entities/assigned-task.js';
import type { TaskDeliverySnapshotStore, TaskService } from '../service-interfaces.js';

export type CliGatewayLog = { timestamp: number; message: string };

/**
 * Live harness/model of the sending agent, captured by the daemon at handoff time.
 * Same shape the backend accepts: reuses the backend's lenient input type.
 */
export type SenderAgentSnapshot = SenderAgentInput;

type HandoffArgs = Parameters<HandoffGatewayOps['handoff']>[0];
/** What the gateway commits to the backend: the CLI args plus daemon-owned fields. */
type CommitHandoffArgs = HandoffArgs & {
  senderAgent?: SenderAgentSnapshot | undefined;
  includeTargetDelivery?: boolean | undefined;
  convexUrl?: string | undefined;
};

export interface CliGatewayService {
  handoff(args: HandoffArgs): Promise<HandoffResult>;
  debugState(): { port: number; logs: readonly CliGatewayLog[] };
}

/** Narrow task-service surface the gateway uses after a handoff commits. */
type HandoffGatewayTaskService = Pick<
  TaskService,
  'recordHandoffOutcome' | 'loadAssignedTaskForAction'
> &
  Partial<Pick<TaskService, 'listTasksForRole' | 'notifyHandoffCommitted'>>;

export function createCliGatewayService(deps: {
  backend: BackendOps;
  port: number;
  machineId: string;
  /** Deployment this daemon reads; the staged prompt names the same backend. */
  convexUrl: string;
  snapshots: TaskDeliverySnapshotStore;
  taskService: HandoffGatewayTaskService;
  /**
   * In-process target wake after a committed handoff with a staged snapshot.
   * Default off; the Convex inbox wake remains active in both modes.
   */
  localHandoffWake?: boolean | undefined;
  /**
   * Resolves the sender's live harness/model for a handoff. May return undefined.
   * If it throws, the handoff still proceeds without a snapshot.
   */
  resolveSenderAgent: (chatroomId: string, role: string) => SenderAgentSnapshot | undefined;
  log?: (message: string) => void;
}): CliGatewayService {
  const logs: CliGatewayLog[] = [];
  const writeLog = (message: string) => {
    logs.push({ timestamp: Date.now(), message });
    if (logs.length > 100) logs.shift();
    (deps.log ?? console.log)(`[CliGateway:${message}]`);
  };
  return {
    handoff: async (args) => {
      writeLog(`request handoff chatroom=${args.chatroomId} role=${args.senderRole}`);
      const senderAgent = captureSenderAgent(deps, args, writeLog);
      const taskIdsBeforeCommit = getActiveTaskIdsForRole(deps, args);
      const result = await commitHandoffMutation(
        deps,
        {
          ...withoutClientOwnedFields(args),
          ...(senderAgent ? { senderAgent } : {}),
          includeTargetDelivery: true,
          convexUrl: deps.convexUrl,
        },
        writeLog
      );
      writeLog(`backend result success=${result.success}`);
      if (result.success) {
        await syncTaskServiceAfterHandoff(deps, args, result, taskIdsBeforeCommit, writeLog);
      }
      return result;
    },
    debugState: () => ({ port: deps.port, logs: [...logs] }),
  };
}

/**
 * Maps a live agent slot to the snapshot stored on the handoff. Undefined when the
 * slot has no harness (never started, or reset to idle). Model is omitted when unset.
 */
export function snapshotSenderAgent(
  slot: { harness?: string | undefined; model?: string | undefined } | undefined
): SenderAgentSnapshot | undefined {
  if (!slot?.harness) return undefined;
  return slot.model ? { harness: slot.harness, model: slot.model } : { harness: slot.harness };
}

/** Resolves the snapshot without ever throwing: a resolver failure only drops the snapshot. */
function captureSenderAgent(
  deps: Pick<Parameters<typeof createCliGatewayService>[0], 'resolveSenderAgent'>,
  args: HandoffArgs,
  writeLog: (message: string) => void
): SenderAgentSnapshot | undefined {
  try {
    return deps.resolveSenderAgent(args.chatroomId, args.senderRole);
  } catch (error) {
    writeLog(
      `sender-agent unavailable chatroom=${args.chatroomId} role=${args.senderRole} error=${error instanceof Error ? error.message : String(error)}`
    );
    return undefined;
  }
}

/**
 * The daemon owns sender identity, the fast-path request and the deployment
 * URL. Any `senderAgent`, `includeTargetDelivery`, `targetDelivery` or
 * `convexUrl` the client put in the socket payload is dropped, so only
 * daemon-resolved values reach the backend.
 */
function withoutClientOwnedFields(args: HandoffArgs): CommitHandoffArgs {
  const {
    senderAgent: _clientSupplied,
    includeTargetDelivery: _clientFlag,
    targetDelivery: _clientDelivery,
    convexUrl: _clientConvexUrl,
    ...trusted
  } = args as HandoffArgs & {
    senderAgent?: unknown;
    includeTargetDelivery?: unknown;
    targetDelivery?: unknown;
    convexUrl?: unknown;
  };
  return trusted;
}

/**
 * Task ids the sender held before the handoff commits — `recordHandoffOutcome`
 * clears them from the sender's local read model alongside the adopted task.
 */
function getActiveTaskIdsForRole(
  deps: { taskService: HandoffGatewayTaskService },
  args: Parameters<HandoffGatewayOps['handoff']>[0]
): string[] {
  return (
    deps.taskService
      .listTasksForRole?.(args.chatroomId, args.senderRole)
      .filter((task) => task.status === 'acknowledged' || task.status === 'in_progress')
      .map((task) => task.taskId) ?? []
  );
}

/** Message of a thrown value, for logs. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * True when Convex rejected the call because the backend's `messages.handoff`
 * validator has no named field (a backend older than this CLI).
 */
function isUnknownHandoffArgError(error: unknown, field: string): boolean {
  const message = errorMessage(error);
  return (
    message.includes(field) &&
    /extra field|not in the validator|ArgumentValidationError/.test(message)
  );
}

/**
 * Drops one field the backend validator does not know and logs the fallback.
 * Convex validates arguments before the handler runs, so each rejected call
 * wrote nothing and the retry cannot duplicate a handoff.
 */
// fallow-ignore-next-line complexity
function retryArgsAfterUnknownArg(
  args: CommitHandoffArgs,
  error: unknown,
  writeLog: (message: string) => void
): CommitHandoffArgs | undefined {
  if (args.senderAgent && isUnknownHandoffArgError(error, 'senderAgent')) {
    writeLog(
      `sender-agent fallback chatroom=${args.chatroomId} role=${args.senderRole} error=${errorMessage(error)}`
    );
    const { senderAgent: _snapshot, ...withoutSnapshot } = args;
    return withoutSnapshot;
  }
  if (
    args.includeTargetDelivery === true &&
    isUnknownHandoffArgError(error, 'includeTargetDelivery')
  ) {
    writeLog(
      `target-delivery fallback chatroom=${args.chatroomId} role=${args.senderRole} error=${errorMessage(error)}`
    );
    const { includeTargetDelivery: _flag, ...withoutTargetDelivery } = args;
    return withoutTargetDelivery;
  }
  if (args.convexUrl !== undefined && isUnknownHandoffArgError(error, 'convexUrl')) {
    writeLog(
      `convex-url fallback chatroom=${args.chatroomId} role=${args.senderRole} error=${errorMessage(error)}`
    );
    const { convexUrl: _url, ...withoutConvexUrl } = args;
    return withoutConvexUrl;
  }
  return undefined;
}

/**
 * Runs the backend handoff mutation, logging and rethrowing on failure.
 * If the backend rejects daemon-owned additive arguments, retries without each
 * rejected field so the handoff still commits against older backends.
 */
async function commitHandoffMutation(
  deps: { backend: BackendOps },
  args: CommitHandoffArgs,
  writeLog: (message: string) => void
): Promise<HandoffResult> {
  let current: CommitHandoffArgs = args;
  for (;;) {
    try {
      return (await deps.backend.mutation(api.messages.handoff, current)) as HandoffResult;
    } catch (error) {
      const retryArgs = retryArgsAfterUnknownArg(current, error, writeLog);
      if (retryArgs) {
        current = retryArgs;
        continue;
      }
      writeLog(`backend failure=${errorMessage(error)}`);
      throw error;
    }
  }
}

type AdoptedHandoffTask =
  | {
      /** The task came from a validated local `targetDelivery` snapshot. */
      readonly staged: true;
      readonly nextTask: AssignedTask;
    }
  | {
      readonly staged: false;
      readonly nextTask: AssignedTask | undefined;
    };

async function adoptOrStageNextHandoffTask(
  deps: {
    machineId: string;
    snapshots: TaskDeliverySnapshotStore;
    taskService: Pick<TaskService, 'loadAssignedTaskForAction'>;
  },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  result: HandoffResult
): Promise<AdoptedHandoffTask> {
  const staged = validateTargetDelivery(result.targetDelivery, {
    chatroomId: args.chatroomId,
    targetRole: args.targetRole,
    machineId: deps.machineId,
    expectedTaskId: result.newTaskId ?? null,
  });
  if (staged) {
    deps.snapshots.put(staged);
    return { nextTask: staged.snapshot.task, staged: true };
  }
  return { nextTask: await adoptNextHandoffTask(deps, args, result), staged: false };
}

/** Runs the local wake only for an enabled, staged, local target task. */
function maybeNotifyLocalHandoffWake(
  deps: {
    localHandoffWake?: boolean | undefined;
    taskService: Partial<Pick<TaskService, 'notifyHandoffCommitted'>>;
  },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  adopted: AdoptedHandoffTask,
  writeLog: (message: string) => void
): void {
  if (!deps.localHandoffWake || !adopted.staged) return;
  void notifyLocalHandoffWake(deps, args, adopted.nextTask, writeLog);
}

/**
 * Best-effort local wake after the target task and snapshot are recorded.
 * It runs in the background so a slow target delivery never blocks or fails
 * the sender's handoff response; the Convex inbox remains the fallback.
 */
async function notifyLocalHandoffWake(
  deps: {
    taskService: Partial<Pick<TaskService, 'notifyHandoffCommitted'>>;
  },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  task: AssignedTask,
  writeLog: (message: string) => void
): Promise<void> {
  if (!deps.taskService.notifyHandoffCommitted) return;
  try {
    const outcome = await deps.taskService.notifyHandoffCommitted({ task });
    if (outcome.status === 'delivered') {
      writeLog(
        `local-wake delivered=${outcome.deliveredTaskIds.join(',')} chatroom=${args.chatroomId} role=${args.targetRole} task=${task.taskId}`
      );
    } else {
      writeLog(
        `local-wake skipped=${outcome.reason} chatroom=${args.chatroomId} role=${args.targetRole} task=${task.taskId}`
      );
    }
  } catch (error) {
    writeLog(
      `local-wake failure chatroom=${args.chatroomId} role=${args.targetRole} error=${errorMessage(error)}`
    );
  }
}

/**
 * Post-commit sync: adopt the handoff's new task into the target role's local
 * state, then record the sender-side outcome. On failure the sender's task
 * cleanup still runs so the next reconcile is not blocked by stale state.
 */
async function syncTaskServiceAfterHandoff(
  deps: {
    machineId: string;
    snapshots: TaskDeliverySnapshotStore;
    localHandoffWake?: boolean | undefined;
    taskService: HandoffGatewayTaskService;
  },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  result: HandoffResult,
  taskIdsBeforeCommit: string[],
  writeLog: (message: string) => void
): Promise<void> {
  try {
    const adopted = await adoptOrStageNextHandoffTask(deps, args, result);
    await deps.taskService.recordHandoffOutcome({
      chatroomId: args.chatroomId,
      role: args.senderRole,
      targetRole: args.targetRole,
      nextTask: adopted.nextTask,
      taskIds: taskIdsBeforeCommit,
    });
    writeLog(
      `task-service updated chatroom=${args.chatroomId} role=${args.senderRole}` +
        (adopted.nextTask ? ` adopted=${adopted.nextTask.taskId}` : '')
    );
    maybeNotifyLocalHandoffWake(deps, args, adopted, writeLog);
  } catch (error) {
    writeLog(
      `post-commit sync failure chatroom=${args.chatroomId} error=${error instanceof Error ? error.message : String(error)}`
    );
    await recordFallbackHandoffOutcome(deps, args, writeLog);
  }
}

/** Loads the handoff's new task for the target role (skipped for user targets). */
async function adoptNextHandoffTask(
  deps: { taskService: Pick<TaskService, 'loadAssignedTaskForAction'> },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  result: HandoffResult
): Promise<AssignedTask | undefined> {
  if (!result.newTaskId || args.targetRole.toLowerCase() === 'user') return undefined;
  return (
    (await deps.taskService.loadAssignedTaskForAction({
      chatroomId: args.chatroomId,
      role: args.targetRole,
      taskId: result.newTaskId,
    })) ?? undefined
  );
}

/** Best-effort sender cleanup when the post-commit sync failed mid-way. */
async function recordFallbackHandoffOutcome(
  deps: { taskService: Pick<TaskService, 'recordHandoffOutcome'> },
  args: Parameters<HandoffGatewayOps['handoff']>[0],
  writeLog: (message: string) => void
): Promise<void> {
  try {
    await deps.taskService.recordHandoffOutcome({
      chatroomId: args.chatroomId,
      role: args.senderRole,
      targetRole: args.targetRole,
    });
  } catch (cleanupError) {
    writeLog(
      `post-commit cleanup failure chatroom=${args.chatroomId} error=${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
    );
  }
}
