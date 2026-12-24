/**
 * Handoff commit policy for the CLI gateway service.
 *
 * The service keeps the gateway entry, the handoff log ring, and the debug
 * state. This module holds the commit orchestration: capture the sender agent,
 * commit the handoff mutation with old-backend argument fallbacks, then sync
 * the target task and sender outcome into the local task service.
 */
import type { AssignedTask, AssignedTaskLookupResult } from '../entities/assigned-task.js';

/** Live harness/model of the sending agent, captured by the daemon at handoff time. */
export interface SenderAgentSnapshot {
  readonly harness: string;
  readonly model?: string | undefined;
}

/** Handoff request fields the client supplies. */
export interface HandoffRequest {
  readonly sessionId: string;
  readonly chatroomId: string;
  readonly senderRole: string;
  readonly content: string;
  readonly targetRole: string;
  /** Bound attachment ids, in the order the files were supplied. */
  readonly attachedFileIds?: readonly string[] | undefined;
  /** Version-pinned artifact ids the handoff references, in the order supplied. */
  readonly attachedArtifactIds?: readonly string[] | undefined;
}

/** What the gateway commits to the backend: the client args plus daemon-owned fields. */
export interface CommitHandoffPayload extends HandoffRequest {
  readonly senderAgent?: SenderAgentSnapshot | undefined;
  readonly includeTargetDelivery?: boolean | undefined;
  readonly convexUrl?: string | undefined;
  /**
   * True when the local task store holds active work for the sender role. The
   * backend dedups a terminal handoff only when this flag is false.
   */
  readonly hasActiveSenderWork?: boolean | undefined;
}

/** Backend handoff result fields the commit policy reads. */
export interface CommitHandoffResult {
  readonly success: boolean;
  readonly newTaskId?: string | null | undefined;
  readonly targetDelivery?: unknown;
}

/** Backend handoff result plus the task ids this daemon completed locally. */
export type CommittedHandoffResult<TResult extends CommitHandoffResult> = TResult & {
  readonly completedTaskIds: readonly string[];
};

/** Outcome reported by the local wake after a committed handoff. */
export type HandoffWakeOutcome =
  | { readonly status: 'delivered'; readonly deliveredTaskIds: readonly string[] }
  | { readonly status: 'skipped'; readonly reason: string };

/** Target delivery validated against this daemon's ownership and ready to stage. */
export interface StagedTargetDelivery<TSnapshot extends { readonly task: AssignedTask }> {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
  readonly snapshot: TSnapshot;
}

/** Task-service surface the commit policy uses after a handoff commits. */
export interface HandoffTaskServicePort {
  listTasksForRole?: ((chatroomId: string, role: string) => readonly AssignedTask[]) | undefined;
  loadAssignedTaskForAction: (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }) => Promise<AssignedTaskLookupResult>;
  /**
   * Completes the role's active tasks in the local durable store and queues
   * their `completed` projection facts. Returns the ids this call completed.
   */
  completeActiveTasksForRole: (args: { chatroomId: string; role: string }) => readonly string[];
  recordHandoffOutcome: (args: {
    chatroomId: string;
    role: string;
    targetRole: string;
    nextTask?: AssignedTask | undefined;
    taskIds?: readonly string[] | undefined;
  }) => Promise<void>;
  notifyHandoffCommitted?:
    ((args: { task: AssignedTask }) => Promise<HandoffWakeOutcome>) | undefined;
}

/** Ports the commit policy calls; the gateway service supplies the adapters. */
export interface CommitHandoffDeps<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
> {
  readonly machineId: string;
  /** Deployment this daemon reads; the staged prompt names the same backend. */
  readonly convexUrl: string;
  /**
   * In-process target wake after a committed handoff with a staged snapshot.
   * Default off; the Convex inbox wake remains active in both modes.
   */
  readonly localHandoffWake?: boolean | undefined;
  /** Commits the backend handoff mutation. Throws when the backend rejects the call. */
  readonly commitBackend: (args: CommitHandoffPayload) => Promise<TResult>;
  /** Resolves the sender's live harness/model. May throw; the handoff still proceeds. */
  readonly resolveSenderAgent: (
    chatroomId: string,
    role: string
  ) => SenderAgentSnapshot | undefined;
  /** Validates the additive target delivery against this daemon's ownership. */
  readonly validateTargetDelivery: (
    raw: unknown,
    expected: {
      chatroomId: string;
      targetRole: string;
      machineId: string;
      expectedTaskId: string | null;
    }
  ) => StagedTargetDelivery<TSnapshot> | undefined;
  readonly snapshots: {
    put(entry: { chatroomId: string; role: string; taskId: string; snapshot: TSnapshot }): void;
  };
  readonly taskService: HandoffTaskServicePort;
  /** Writes one line to the gateway handoff log. */
  readonly writeLog: (message: string) => void;
}

/**
 * Commits one handoff and syncs the local task state.
 *
 * The daemon owns sender identity, the fast-path request, and the deployment
 * URL. After a successful commit it adopts or stages the target task, records
 * the sender outcome, and optionally wakes the local target role.
 */
export async function commitHandoff<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: CommitHandoffDeps<TSnapshot, TResult>,
  request: HandoffRequest
): Promise<CommittedHandoffResult<TResult>> {
  deps.writeLog(`request handoff chatroom=${request.chatroomId} role=${request.senderRole}`);
  const senderAgent = captureSenderAgent(deps, request);
  const taskIdsBeforeCommit = getActiveTaskIdsForRole(deps, request);
  const result = await commitHandoffMutation(deps, {
    ...withoutClientOwnedFields(request),
    ...(senderAgent ? { senderAgent } : {}),
    hasActiveSenderWork: taskIdsBeforeCommit.length > 0,
    includeTargetDelivery: true,
    convexUrl: deps.convexUrl,
  });
  deps.writeLog(`backend result success=${result.success}`);
  if (!result.success) return { ...result, completedTaskIds: [] };
  // The daemon owns completion: one local transition and one projection fact
  // per active sender task. A deduped duplicate handoff has none to complete.
  const completedTaskIds = completeSenderTasks(deps, request);
  await syncTaskServiceAfterHandoff(deps, request, result, taskIdsBeforeCommit);
  return { ...result, completedTaskIds };
}

/** Resolves the snapshot without ever throwing: a resolver failure only drops the snapshot. */
function captureSenderAgent<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: CommitHandoffDeps<TSnapshot, TResult>,
  request: HandoffRequest
): SenderAgentSnapshot | undefined {
  try {
    return deps.resolveSenderAgent(request.chatroomId, request.senderRole);
  } catch (error) {
    deps.writeLog(
      `sender-agent unavailable chatroom=${request.chatroomId} role=${request.senderRole} error=${errorMessage(error)}`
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
function withoutClientOwnedFields(request: HandoffRequest): CommitHandoffPayload {
  const {
    senderAgent: _clientSupplied,
    includeTargetDelivery: _clientFlag,
    targetDelivery: _clientDelivery,
    convexUrl: _clientConvexUrl,
    ...trusted
  } = request as HandoffRequest & {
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
  deps: { taskService: Pick<HandoffTaskServicePort, 'listTasksForRole'> },
  request: HandoffRequest
): string[] {
  return (
    deps.taskService
      .listTasksForRole?.(request.chatroomId, request.senderRole)
      .filter((task) => task.status === 'acknowledged' || task.status === 'in_progress')
      .map((task) => task.taskId) ?? []
  );
}

/** Message of a thrown value, for logs. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Completes the sender's active tasks in the local durable store after the
 * handoff commits. A completion failure never fails the committed handoff.
 */
function completeSenderTasks<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: Pick<CommitHandoffDeps<TSnapshot, TResult>, 'taskService' | 'writeLog'>,
  request: HandoffRequest
): readonly string[] {
  try {
    const completed = deps.taskService.completeActiveTasksForRole({
      chatroomId: request.chatroomId,
      role: request.senderRole,
    });
    if (completed.length > 0) {
      deps.writeLog(
        `completed tasks=${completed.join(',')} chatroom=${request.chatroomId} role=${request.senderRole}`
      );
    }
    return completed;
  } catch (error) {
    deps.writeLog(
      `local completion failure chatroom=${request.chatroomId} role=${request.senderRole} error=${errorMessage(error)}`
    );
    return [];
  }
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
  args: CommitHandoffPayload,
  error: unknown,
  writeLog: (message: string) => void
): CommitHandoffPayload | undefined {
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
  if (
    args.hasActiveSenderWork !== undefined &&
    isUnknownHandoffArgError(error, 'hasActiveSenderWork')
  ) {
    writeLog(
      `active-sender-work fallback chatroom=${args.chatroomId} role=${args.senderRole} error=${errorMessage(error)}`
    );
    const { hasActiveSenderWork: _flag, ...withoutFlag } = args;
    return withoutFlag;
  }
  return undefined;
}

/**
 * Runs the backend handoff mutation, logging and rethrowing on failure.
 * If the backend rejects daemon-owned additive arguments, retries without each
 * rejected field so the handoff still commits against older backends.
 */
async function commitHandoffMutation<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: Pick<CommitHandoffDeps<TSnapshot, TResult>, 'commitBackend' | 'writeLog'>,
  args: CommitHandoffPayload
): Promise<TResult> {
  let current: CommitHandoffPayload = args;
  for (;;) {
    try {
      return await deps.commitBackend(current);
    } catch (error) {
      const retryArgs = retryArgsAfterUnknownArg(current, error, deps.writeLog);
      if (retryArgs) {
        current = retryArgs;
        continue;
      }
      deps.writeLog(`backend failure=${errorMessage(error)}`);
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
  | { readonly staged: false; readonly nextTask: AssignedTask | undefined };

async function adoptOrStageNextHandoffTask<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: CommitHandoffDeps<TSnapshot, TResult>,
  request: HandoffRequest,
  result: TResult
): Promise<AdoptedHandoffTask> {
  const staged = deps.validateTargetDelivery(result.targetDelivery, {
    chatroomId: request.chatroomId,
    targetRole: request.targetRole,
    machineId: deps.machineId,
    expectedTaskId: result.newTaskId ?? null,
  });
  if (staged) {
    deps.snapshots.put(staged);
    return { nextTask: staged.snapshot.task, staged: true };
  }
  return { nextTask: await adoptNextHandoffTask(deps, request, result), staged: false };
}

/** Loads the handoff's new task for the target role (skipped for user targets). */
async function adoptNextHandoffTask<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: Pick<CommitHandoffDeps<TSnapshot, TResult>, 'taskService'>,
  request: HandoffRequest,
  result: TResult
): Promise<AssignedTask | undefined> {
  if (!result.newTaskId || request.targetRole.toLowerCase() === 'user') return undefined;
  const lookup = await deps.taskService.loadAssignedTaskForAction({
    chatroomId: request.chatroomId,
    role: request.targetRole,
    taskId: result.newTaskId,
  });
  return lookup.kind === 'found' ? lookup.task : undefined;
}

/**
 * Post-commit sync: adopt the handoff's new task into the target role's local
 * state, then record the sender-side outcome. On failure the sender's task
 * cleanup still runs so the next reconcile is not blocked by stale state.
 */
async function syncTaskServiceAfterHandoff<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: CommitHandoffDeps<TSnapshot, TResult>,
  request: HandoffRequest,
  result: TResult,
  taskIdsBeforeCommit: string[]
): Promise<void> {
  try {
    const adopted = await adoptOrStageNextHandoffTask(deps, request, result);
    await deps.taskService.recordHandoffOutcome({
      chatroomId: request.chatroomId,
      role: request.senderRole,
      targetRole: request.targetRole,
      nextTask: adopted.nextTask,
      taskIds: taskIdsBeforeCommit,
    });
    deps.writeLog(
      `task-service updated chatroom=${request.chatroomId} role=${request.senderRole}` +
        (adopted.nextTask ? ` adopted=${adopted.nextTask.taskId}` : '')
    );
    maybeNotifyLocalHandoffWake(deps, request, adopted);
  } catch (error) {
    deps.writeLog(
      `post-commit sync failure chatroom=${request.chatroomId} error=${errorMessage(error)}`
    );
    await recordFallbackHandoffOutcome(deps, request);
  }
}

/** Runs the local wake only for an enabled, staged, local target task. */
function maybeNotifyLocalHandoffWake<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: CommitHandoffDeps<TSnapshot, TResult>,
  request: HandoffRequest,
  adopted: AdoptedHandoffTask
): void {
  if (!deps.localHandoffWake || !adopted.staged) return;
  void notifyLocalHandoffWake(deps, request, adopted.nextTask);
}
/**
 * Best-effort local wake after the target task and snapshot are recorded.
 * It runs in the background so a slow target delivery never blocks or fails
 * the sender's handoff response; the Convex inbox remains the fallback.
 */
async function notifyLocalHandoffWake<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: Pick<CommitHandoffDeps<TSnapshot, TResult>, 'taskService' | 'writeLog'>,
  request: HandoffRequest,
  nextTask: AssignedTask
): Promise<void> {
  if (!deps.taskService.notifyHandoffCommitted) return;
  try {
    const outcome = await deps.taskService.notifyHandoffCommitted({ task: nextTask });
    if (outcome.status === 'delivered') {
      deps.writeLog(
        `local-wake delivered=${outcome.deliveredTaskIds.join(',')} chatroom=${request.chatroomId} role=${request.targetRole} task=${nextTask.taskId}`
      );
    } else {
      deps.writeLog(
        `local-wake skipped=${outcome.reason} chatroom=${request.chatroomId} role=${request.targetRole} task=${nextTask.taskId}`
      );
    }
  } catch (error) {
    deps.writeLog(
      `local-wake failure chatroom=${request.chatroomId} role=${request.targetRole} error=${errorMessage(error)}`
    );
  }
}

/** Best-effort sender cleanup when the post-commit sync failed mid-way. */
async function recordFallbackHandoffOutcome<
  TSnapshot extends { readonly task: AssignedTask },
  TResult extends CommitHandoffResult,
>(
  deps: Pick<CommitHandoffDeps<TSnapshot, TResult>, 'taskService' | 'writeLog'>,
  request: HandoffRequest
): Promise<void> {
  try {
    await deps.taskService.recordHandoffOutcome({
      chatroomId: request.chatroomId,
      role: request.senderRole,
      targetRole: request.targetRole,
    });
  } catch (cleanupError) {
    deps.writeLog(
      `post-commit cleanup failure chatroom=${request.chatroomId} error=${errorMessage(cleanupError)}`
    );
  }
}
