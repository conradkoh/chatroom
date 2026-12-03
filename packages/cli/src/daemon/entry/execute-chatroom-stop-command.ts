import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';

// fallow-ignore-file complexity
import { normalizeWorkingDirForLookup } from '../../infrastructure/services/workspace/normalize-working-dir.js';
import { runRoleScopedStop } from '../services/agent-process-service/index.js';
import type {
  AgentProcessManager,
  AgentProcessManagerService,
  AgentWorkManager,
  TaskService,
} from '../services/service-interfaces.js';

export async function executeChatroomStopCommand(args: {
  apm: AgentProcessManager;
  chatroomId: string;
  commandId: string;
  role?: string | undefined;
  workingDir?: string | undefined;
  finalizeChatroom?: boolean | undefined;
  /** A marked team-switch stop: room-wide discovery across every directory. */
  teamSwitch?: boolean | undefined;
  runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'];
  nativeDelivery: Pick<AgentWorkManager, 'prepareRoleRecovery' | 'recoverStoppedRole'>;
  taskService: Pick<TaskService, 'listMachineTaskRolesForChatroom'>;
}): Promise<void> {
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

  // A marked team-switch stop must never treat a failed persistence read as an
  // empty target set: the barrier only clears on a confirmed stop.
  const discoveryOptions = { propagateDiscoveryFailure: args.teamSwitch === true };
  const targets = await args.apm.discoverStopTargets(args.chatroomId, discoveryOptions);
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
    // A room-wide switch stops the same role in every directory it runs in.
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
            const remainingTargets = await args.apm.discoverStopTargets(
              args.chatroomId,
              discoveryOptions
            );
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
              // The switch must not kick native task delivery itself.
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
