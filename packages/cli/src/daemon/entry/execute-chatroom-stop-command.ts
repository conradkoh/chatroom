import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';

// fallow-ignore-file complexity
import { normalizeWorkingDirForLookup } from '../../infrastructure/services/workspace/normalize-working-dir.js';
import {
  createChatroomScopeBarrier,
  isProcessAliveStrict,
  runExactTargetsStop,
  runRoleScopedStop,
} from '../services/agent-process-service/index.js';
import type {
  AgentProcessManager,
  AgentProcessManagerService,
  AgentWorkManager,
  TaskService,
} from '../services/service-interfaces.js';

/**
 * Executes one daemon stop command.
 *
 * A marked team switch proves the stop: it holds the local room fence, drains
 * already-admitted local work, reads the persisted manifest strictly, stops the
 * exact captured targets, recovers every affected role, verifies strictly and
 * only then enqueues the durable shutdown completion with `stopProof`.
 * The ordinary branch keeps its per-role discovery and recovery semantics.
 */
export async function executeChatroomStopCommand(args: {
  apm: AgentProcessManager;
  chatroomId: string;
  commandId: string;
  role?: string | undefined;
  workingDir?: string | undefined;
  finalizeChatroom?: boolean | undefined;
  /** A marked team-switch stop: room-wide strict proof across every directory. */
  teamSwitch?: boolean | undefined;
  runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'];
  nativeDelivery: Pick<AgentWorkManager, 'prepareRoleRecovery' | 'recoverStoppedRole'>;
  taskService: Pick<TaskService, 'listMachineTaskRolesForChatroom'>;
}): Promise<void> {
  if (args.teamSwitch) return executeMarkedTeamSwitchStop(args);

  if (args.role)
    args.apm.markStopIntent(args.chatroomId, args.role, 'user.stop', undefined, args.workingDir);
  else if (!args.workingDir) {
    args.apm.markChatroomStopIntent(args.chatroomId, 'user.stop');
  }

  const confirmedDeps = args.apm.getConfirmedStopAdapterDeps();
  const scopeDir = args.workingDir ? normalizeWorkingDirForLookup(args.workingDir) : undefined;
  const isInScope = (target: { workingDir?: string | undefined }) =>
    scopeDir === undefined ||
    (target.workingDir !== undefined &&
      normalizeWorkingDirForLookup(target.workingDir) === scopeDir);

  const targets = await args.apm.discoverStopTargets(args.chatroomId);
  // role + working-dir spelling used for serialization and stop intent. For a
  // workspace-scoped stop this is the matched slot's own spelling (slot keys use
  // the raw launch path), not the command's normalized spelling.
  const stopScopes = new Map<string, { role: string; workingDir: string | undefined }>();
  const addScope = (role: string, workingDir: string | undefined) => {
    const key = `${role.toLowerCase()}|${workingDir ?? ''}`;
    if (!stopScopes.has(key)) stopScopes.set(key, { role, workingDir });
  };
  for (const target of targets) {
    if (target.chatroomId !== args.chatroomId) continue;
    const role = target.role.toLowerCase();
    if (args.role && role !== args.role.toLowerCase()) continue;
    if (!isInScope(target)) continue;
    // A room-wide stop stops the same role in every directory it runs in.
    if (args.teamSwitch) addScope(role, target.workingDir);
    else if (![...stopScopes.values()].some((scope) => scope.role.toLowerCase() === role))
      addScope(role, args.workingDir ? target.workingDir : undefined);
  }
  if (args.role && stopScopes.size === 0) addScope(args.role.toLowerCase(), args.workingDir);
  if (!args.role && !args.workingDir) {
    for (const role of await args.taskService.listMachineTaskRolesForChatroom(args.chatroomId))
      if (
        ![...stopScopes.values()].some((scope) => scope.role.toLowerCase() === role.toLowerCase())
      )
        addScope(role.toLowerCase(), undefined);
  }

  // Recovery is per role, not per directory: claim it once across all scopes.
  const recoveryClaimed = new Set<string>();
  const results = await Promise.allSettled(
    [...stopScopes.values()].map(({ role, workingDir }) =>
      args.runSerializedForAgent(
        { chatroomId: args.chatroomId, role, workingDir },
        { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
        async (_ops, context) => {
          if (context.signal.aborted) throw context.signal.reason;
          const normalizedRole = role.toLowerCase();
          const doRecover = !recoveryClaimed.has(normalizedRole);
          if (doRecover) recoveryClaimed.add(normalizedRole);
          if (doRecover)
            await args.nativeDelivery.prepareRoleRecovery({ chatroomId: args.chatroomId, role });
          const result = await runRoleScopedStop({
            apm: args.apm,
            confirmedDeps,
            chatroomId: args.chatroomId,
            role,
            reason: 'user.stop',
            workingDir,
          });
          if (result.failures.length > 0)
            throw new AggregateError(
              result.failures.map((failure) => failure.error),
              `agent stop failed room=${args.chatroomId} role=${role}`
            );

          if (args.workingDir && !args.teamSwitch) {
            // Re-discover after stopping so targets stopped by this operation are
            // not mistaken for live processes outside the requested directory.
            const remainingTargets = await args.apm.discoverStopTargets(args.chatroomId);
            const liveOutsideScope = remainingTargets.some(
              (target) =>
                target.chatroomId === args.chatroomId &&
                target.role.toLowerCase() === role &&
                !isInScope(target)
            );
            if (liveOutsideScope)
              throw new Error(
                `cannot recover role with a live process outside working directory room=${args.chatroomId} role=${role}`
              );
          }

          if (doRecover)
            await args.nativeDelivery.recoverStoppedRole({
              chatroomId: args.chatroomId,
              role,
              mode: 'explicit',
              ...(args.teamSwitch ? { reconcile: false } : {}),
            });
        }
      )
    )
  );
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  );
  for (const error of failures) console.warn('[daemon] chatroom stop attempt failed', error);
  if (failures.length > 0)
    throw new AggregateError(failures, `chatroom stop failed room=${args.chatroomId}`);

  // Persist the backend acknowledgement only after every process stop and role
  // recovery has succeeded. Delivery can finish after reconnect.
  await confirmedDeps.lifecycleOutbox.enqueue({
    kind: 'chatroom_shutdown_complete',
    chatroomId: args.chatroomId,
    commandId: args.commandId,
    ...(args.finalizeChatroom === undefined ? {} : { finalizeChatroom: args.finalizeChatroom }),
    revisionKey: `shutdown:${args.commandId}`,
    emittedAt: Date.now(),
  });
}

/**
 * Marked team-switch stop: the completion is proof of a physically verified
 * stop, not a best-effort acknowledgement.
 *
 * Order (Decision 1):
 *   fence → drain admitted work → strict capture → prepare recovery per role →
 *   exact stop of captured targets → recover each role once → sync slots →
 *   strict discovery + strict liveness → durable completion with `stopProof`.
 */
async function executeMarkedTeamSwitchStop(args: {
  apm: AgentProcessManager;
  chatroomId: string;
  commandId: string;
  finalizeChatroom?: boolean | undefined;
  nativeDelivery: Pick<AgentWorkManager, 'prepareRoleRecovery' | 'recoverStoppedRole'>;
  taskService: Pick<TaskService, 'listMachineTaskRolesForChatroom'>;
}): Promise<void> {
  const barrier = createChatroomScopeBarrier();
  const release = await barrier.acquire(args.chatroomId);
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
    for (const role of await args.taskService.listMachineTaskRolesForChatroom(args.chatroomId))
      affectedRoles.add(role.toLowerCase());

    // 4. Prepare recovery once per affected role before stopping anything.
    for (const role of affectedRoles)
      await args.nativeDelivery.prepareRoleRecovery({ chatroomId: args.chatroomId, role });

    const confirmedDeps = args.apm.getConfirmedStopAdapterDeps();

    // 5. Execute exactly the captured set with strict liveness.
    const stopResult =
      captured.length > 0
        ? await runExactTargetsStop({
            apm: args.apm,
            confirmedDeps,
            stopCommandId: args.commandId,
            chatroomId: args.chatroomId,
            targets: captured,
            reason: 'user.stop',
          })
        : { targets: [], failures: [] };
    if (stopResult.failures.length > 0)
      throw new AggregateError(
        stopResult.failures.map((failure) => failure.error),
        `marked agent stop failed room=${args.chatroomId}`
      );

    // 6. Recover each role once, after all of its directories are stopped. The
    //    switch must not kick native task delivery itself.
    for (const role of affectedRoles)
      await args.nativeDelivery.recoverStoppedRole({
        chatroomId: args.chatroomId,
        role,
        mode: 'explicit',
        reconcile: false,
      });

    // 7. Invalidate local PID state for physically confirmed targets.
    await args.apm.syncSlotsAfterScopedStop(stopResult);

    // 8. Strict final verification under the same fence. A captured process
    //    still alive, a newly discovered live target, or an uncertain read/probe
    //    fails the proof. Dead stale entries may remain.
    const remaining = await args.apm.discoverStopTargets(args.chatroomId, {
      failureMode: 'strict',
    });
    const kill = confirmedDeps.processes.kill;
    for (const target of remaining) {
      if (target.chatroomId !== args.chatroomId) continue;
      if (isProcessAliveStrict(kill, target.pid))
        throw new Error(
          `residual live agent after marked stop room=${args.chatroomId} role=${target.role} pid=${target.pid}`
        );
    }
    for (const target of captured) {
      if (isProcessAliveStrict(kill, target.pid))
        throw new Error(
          `captured agent still alive after marked stop room=${args.chatroomId} role=${target.role} pid=${target.pid}`
        );
    }

    // 9. Durable completion, carrying the protocol proof.
    await confirmedDeps.lifecycleOutbox.enqueue({
      kind: 'chatroom_shutdown_complete',
      chatroomId: args.chatroomId,
      commandId: args.commandId,
      ...(args.finalizeChatroom === undefined ? {} : { finalizeChatroom: args.finalizeChatroom }),
      revisionKey: `shutdown:${args.commandId}`,
      emittedAt: Date.now(),
      stopProof: 'verified-targets',
    });
  } finally {
    release();
  }
}
