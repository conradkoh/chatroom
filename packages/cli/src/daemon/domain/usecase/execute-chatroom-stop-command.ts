// fallow-ignore-file complexity
import type { AgentLifecycleFact, StoppedTarget } from '../entities/agent-lifecycle-fact.js';
import type { AgentStopTargetDescriptor } from '../entities/agent-stop.js';
import type { ClaimedStopCommand } from '../entities/claimed-machine-command.js';
import { normalizeWorkingDirForLookup } from '../entities/workspace.js';

/** Stop-intent and discovery surface of the agent process manager. */
export interface AgentProcessManagerStopPort {
  markStopIntent(
    chatroomId: string,
    role: string,
    reason: string,
    pid?: number,
    workingDir?: string
  ): void;
  markChatroomStopIntent(chatroomId: string, reason: string): void;
  /** Roles that hold stop intent in the room, including slots with no process. */
  listStopIntentTargets(chatroomId: string): StoppedTarget[];
  discoverStopTargets(
    chatroomId: string,
    options?: { failureMode?: 'best-effort' | 'strict' }
  ): Promise<AgentStopTargetDescriptor[]>;
  awaitRoomLifecycleSettled(chatroomId: string): Promise<void>;
  getConfirmedStopAdapterDeps(): ConfirmedStopDepsPort;
}

export interface ConfirmedStopDepsPort {
  lifecycleOutbox: { enqueue(fact: AgentLifecycleFact): Promise<unknown> };
  processes: { kill(pid: number, signal?: number): void };
}

/** Role-scoped native delivery stop. */
export interface NativeDeliveryStopPort {
  stopRole(args: {
    chatroomId: string;
    role: string;
    reason: 'user.stop';
    mode: 'explicit';
    reconcile?: boolean | undefined;
  }): Promise<unknown>;
}

/** Task roles known to the backend for a room. */
export interface ChatroomTaskRolesPort {
  listMachineTaskRolesForChatroom(chatroomId: string): Promise<readonly string[]>;
}

/** Room fence shared with agent spawn admission; new local starts are refused while held. */
export interface ChatroomScopeBarrierPort {
  acquire(chatroomId: string): Promise<() => void>;
}

/** Strict OS liveness probe used to verify a marked stop proof. */
export interface StopLivenessPort {
  isAlive(pid: number): boolean;
}

export type StopCommandDeps = {
  apm: AgentProcessManagerStopPort;
  nativeDelivery: NativeDeliveryStopPort;
  taskService: ChatroomTaskRolesPort;
  /** Backend role-scoped stop, called after the daemon stop succeeds. */
  agentStop: {
    stopRole(input: { chatroomId: string; role: string }): Promise<unknown>;
  };
  barrier: ChatroomScopeBarrierPort;
  liveness: StopLivenessPort;
  /** Daemon-local persisted state cleared after a room-wide stop succeeds. */
  localState?:
    | {
        clearChatroomAgentPids(chatroomId: string): Promise<void>;
      }
    | undefined;
};

/**
 * One daemon stop command. The `kind` discriminant is the only way to express a
 * marked team switch, and a marked switch carries no per-agent scope.
 */
export type ChatroomStopCommand = {
  chatroomId: string;
  commandId: string;
  finalizeChatroom?: boolean | undefined;
} & (
  | { kind: 'ordinary'; role?: string; workingDir?: string; workspaceId?: string }
  | { kind: 'team-switch'; role?: never; workingDir?: never; workspaceId?: never }
);

/**
 * Adapts a claimed inbox command to the executor. Historical inbox rows may
 * carry a marker beside scope fields, so validity is enforced here exactly once
 * before the executor can take a fence, signal a process or enqueue a fact.
 */
export async function executeClaimedChatroomStopCommand({
  claim,
  ...deps
}: StopCommandDeps & { claim: ClaimedStopCommand }): Promise<void> {
  const {
    chatroomId,
    commandId,
    finalizeChatroom,
    teamSwitchChatroomId,
    role,
    workingDir,
    workspaceId,
  } = claim;
  const common = { chatroomId, commandId, finalizeChatroom };
  if (teamSwitchChatroomId !== undefined) {
    if (
      teamSwitchChatroomId !== chatroomId ||
      role !== undefined ||
      workingDir !== undefined ||
      workspaceId !== undefined
    ) {
      throw new Error(
        'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
      );
    }
    return executeChatroomStopCommand({ ...deps, command: { ...common, kind: 'team-switch' } });
  }
  return executeChatroomStopCommand({
    ...deps,
    command: {
      ...common,
      kind: 'ordinary',
      ...(role === undefined ? {} : { role }),
      ...(workingDir === undefined ? {} : { workingDir }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
    },
  });
}

/**
 * Executes one daemon stop command.
 *
 * A marked team switch proves the stop: it holds the local room fence, drains
 * already-admitted local work, reads the persisted manifest strictly, stops and
 * recovers every affected role through the one role-scoped stop contract without
 * reconciling, verifies every captured target strictly and only then enqueues
 * the durable shutdown completion with `stopProof`.
 * The ordinary branch keeps its per-role discovery and recovery semantics.
 */
// Tests drive the ordinary executor directly; the daemon entry uses the claimed adapter.
// fallow-ignore-next-line unused-export
export async function executeChatroomStopCommand({
  command,
  ...deps
}: StopCommandDeps & { command: ChatroomStopCommand }): Promise<void> {
  if (command.kind === 'team-switch') return executeMarkedTeamSwitchStop({ ...deps, ...command });

  const {
    chatroomId,
    commandId,
    finalizeChatroom,
    role: requestedRole,
    workingDir: requestedWorkingDir,
  } = command;

  if (requestedRole)
    deps.apm.markStopIntent(chatroomId, requestedRole, 'user.stop', undefined, requestedWorkingDir);
  else if (!requestedWorkingDir) {
    deps.apm.markChatroomStopIntent(chatroomId, 'user.stop');
  }

  const scopeDir = requestedWorkingDir
    ? normalizeWorkingDirForLookup(requestedWorkingDir)
    : undefined;
  const isInScope = (target: { workingDir?: string | undefined }) =>
    scopeDir === undefined ||
    (target.workingDir !== undefined &&
      normalizeWorkingDirForLookup(target.workingDir) === scopeDir);

  const targets = await deps.apm.discoverStopTargets(chatroomId);
  // Lowercased role names for the role-scoped stop. The stop resets every slot
  // of a role, so a workspace-scoped stop refuses while a same-role process
  // lives outside the requested directory.
  const roles = new Set<string>();
  for (const target of targets) {
    if (target.chatroomId !== chatroomId) continue;
    const role = target.role.toLowerCase();
    if (requestedRole && role !== requestedRole.toLowerCase()) continue;
    if (!isInScope(target)) continue;
    roles.add(role);
  }
  if (requestedRole && roles.size === 0) roles.add(requestedRole.toLowerCase());
  if (!requestedRole && !requestedWorkingDir) {
    for (const role of await deps.taskService.listMachineTaskRolesForChatroom(chatroomId)) {
      roles.add(role.toLowerCase());
    }
  }

  const results = await Promise.allSettled(
    [...roles].map(async (role) => {
      if (requestedWorkingDir) {
        // The role-scoped reset touches every slot of the role. Refuse before
        // stopping anything while a same-role process lives outside the scope.
        const remainingTargets = await deps.apm.discoverStopTargets(chatroomId);
        const liveOutsideScope = remainingTargets.some(
          (target) =>
            target.chatroomId === chatroomId &&
            target.role.toLowerCase() === role &&
            !isInScope(target)
        );
        if (liveOutsideScope) {
          throw new Error(
            `cannot recover role with a live process outside working directory room=${chatroomId} role=${role}`
          );
        }
      }
      await deps.nativeDelivery.stopRole({
        chatroomId,
        role,
        reason: 'user.stop',
        mode: 'explicit',
      });
      await deps.agentStop.stopRole({ chatroomId, role });
    })
  );
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  );
  for (const error of failures) console.warn('[daemon] chatroom stop attempt failed', error);
  if (failures.length > 0)
    throw new AggregateError(failures, `chatroom stop failed room=${chatroomId}`);

  const confirmedDeps = deps.apm.getConfirmedStopAdapterDeps();
  // The exact stopped scope: every role this stop handled, scoped to the
  // requested directory when the command named one. Convex reconciles only
  // these targets, so the completion survives a deleted command row.
  const stoppedTargets = buildStoppedTargets([
    [...roles].map((role) => ({
      role,
      ...(requestedWorkingDir === undefined ? {} : { workingDir: requestedWorkingDir }),
    })),
  ]);
  // Persist the backend acknowledgement only after every process stop and role
  // recovery has succeeded. Delivery can finish after reconnect.
  await confirmedDeps.lifecycleOutbox.enqueue({
    kind: 'chatroom_shutdown_complete',
    chatroomId,
    commandId,
    ...(finalizeChatroom === undefined ? {} : { finalizeChatroom }),
    stoppedTargets,
    revisionKey: `shutdown:${commandId}`,
    emittedAt: Date.now(),
  });

  if (!requestedRole && !requestedWorkingDir) {
    await deps.localState?.clearChatroomAgentPids(chatroomId);
  }
}

/**
 * Marked team-switch stop: the completion is proof of a physically verified
 * stop, not a best-effort acknowledgement.
 *
 * Order (Decision 1):
 *   fence → drain admitted work → strict capture → stop and recover each
 *   affected role through `stopRole` without reconciling → strict discovery +
 *   strict liveness → durable completion with `stopProof`.
 */
async function executeMarkedTeamSwitchStop(
  args: StopCommandDeps & {
    chatroomId: string;
    commandId: string;
    finalizeChatroom?: boolean | undefined;
  }
): Promise<void> {
  const release = await args.barrier.acquire(args.chatroomId);
  try {
    // 1. Claim stop intent for every known slot and hold the fence. New local
    //    starts are refused from this point.
    args.apm.markChatroomStopIntent(args.chatroomId, 'user.stop');

    // 2. Drain operations that passed admission before the fence.
    await args.apm.awaitRoomLifecycleSettled(args.chatroomId);

    // 3. Strict capture: any read failure other than ENOENT throws.
    const captured = (
      await args.apm.discoverStopTargets(args.chatroomId, { failureMode: 'strict' })
    ).filter((target) => target.chatroomId === args.chatroomId);

    // Claim intent on the raw slot spelling so a trailing-slash difference
    // cannot leave a running slot unmarked.
    for (const target of captured)
      args.apm.markStopIntent(
        args.chatroomId,
        target.role,
        'user.stop',
        target.pid,
        target.workingDir
      );

    const affectedRoles = new Set(captured.map((target) => target.role.toLowerCase()));
    // Task-only roles have no process but may still hold a recovery gate.
    const taskRoles = await args.taskService.listMachineTaskRolesForChatroom(args.chatroomId);
    for (const role of taskRoles) affectedRoles.add(role.toLowerCase());

    // The exact stopped scope: captured processes, task-only roles, and every
    // slot that holds stop intent. Convex resets only these target rows.
    const stoppedTargets = buildStoppedTargets([
      captured,
      taskRoles.map((role) => ({ role })),
      args.apm.listStopIntentTargets(args.chatroomId),
    ]);

    // 4. Stop, reset and recover each affected role through the one stop
    //    contract. The switch must not kick native task delivery itself.
    const stopResults = await Promise.allSettled(
      [...affectedRoles].map(async (role) => {
        await args.nativeDelivery.stopRole({
          chatroomId: args.chatroomId,
          role,
          reason: 'user.stop',
          mode: 'explicit',
          reconcile: false,
        });
        await args.agentStop.stopRole({ chatroomId: args.chatroomId, role });
      })
    );
    const stopFailures = stopResults.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
    if (stopFailures.length > 0)
      throw new AggregateError(stopFailures, `marked agent stop failed room=${args.chatroomId}`);

    const confirmedDeps = args.apm.getConfirmedStopAdapterDeps();

    // 5. Strict final verification under the same fence. A captured process
    //    still alive, a newly discovered live target, or an uncertain read/probe
    //    fails the proof. Dead stale entries may remain.
    try {
      const remaining = await args.apm.discoverStopTargets(args.chatroomId, {
        failureMode: 'strict',
      });
      verifyNoResidualTargets({
        chatroomId: args.chatroomId,
        captured,
        remaining,
        isAlive: (pid) => args.liveness.isAlive(pid),
      });
    } catch (error) {
      throw markStopFailed(args.chatroomId, error);
    }

    // 6. Durable completion, carrying the protocol proof and the stopped scope.
    await confirmedDeps.lifecycleOutbox.enqueue({
      kind: 'chatroom_shutdown_complete',
      chatroomId: args.chatroomId,
      commandId: args.commandId,
      ...(args.finalizeChatroom === undefined ? {} : { finalizeChatroom: args.finalizeChatroom }),
      stoppedTargets,
      revisionKey: `shutdown:${args.commandId}`,
      emittedAt: Date.now(),
      stopProof: 'verified-targets',
    });

    await args.localState?.clearChatroomAgentPids(args.chatroomId);
  } finally {
    release();
  }
}

/**
 * Merges the target sources into one stopped scope, deduplicated by lowercased
 * role and normalized directory. `user` is never a stopped agent target.
 */
function buildStoppedTargets(sources: readonly (readonly StoppedTarget[])[]): StoppedTarget[] {
  const byKey = new Map<string, StoppedTarget>();
  for (const target of sources.flat()) {
    const role = target.role.trim().toLowerCase();
    if (role === '' || role === 'user') continue;
    const workingDir =
      target.workingDir === undefined
        ? undefined
        : normalizeWorkingDirForLookup(target.workingDir) || undefined;
    const normalized: StoppedTarget = {
      role,
      ...(workingDir === undefined ? {} : { workingDir }),
    };
    byKey.set(`${role}\u0000${workingDir ?? ''}`, normalized);
  }
  return [...byKey.values()];
}

/** Fails the proof when a captured or newly discovered target is still live. */
function verifyNoResidualTargets(args: {
  chatroomId: string;
  captured: readonly AgentStopTargetDescriptor[];
  remaining: readonly AgentStopTargetDescriptor[];
  isAlive: (pid: number) => boolean;
}): void {
  for (const target of args.remaining) {
    if (target.chatroomId !== args.chatroomId) continue;
    if (args.isAlive(target.pid))
      throw new Error(
        `residual live agent after marked stop room=${args.chatroomId} role=${target.role} pid=${target.pid}`
      );
  }
  for (const target of args.captured) {
    if (args.isAlive(target.pid))
      throw new Error(
        `captured agent still alive after marked stop room=${args.chatroomId} role=${target.role} pid=${target.pid}`
      );
  }
}

function markStopFailed(chatroomId: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`marked agent stop failed room=${chatroomId}: ${message}`, { cause: error });
}
