import { SCOPE_TARGET_STOP_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import { normalizeAgentStopRole } from '@workspace/shared/domain/agent-stop-command';

import type { AgentProcessManager } from './agent-process-manager.js';
import {
  createStopAgentConfirmedDeps,
  type ConfirmedStopAdapterDeps,
} from './stop-agent-confirmed-adapter.js';
import { buildExitedLifecycleFact } from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AgentStopReason } from '../../../domain/entities/agent-stop.js';
import { normalizeWorkingDirForLookup } from '../../../domain/entities/workspace.js';
import type { StopAgentTargetsDeps } from '../../../domain/usecase/stop-agent-targets.js';
import { stopAgentTargets } from '../../../domain/usecase/stop-agent-targets.js';

const activeChatroomScopeDepth = new Map<string, number>();
export function isChatroomStopScopeActive(chatroomId: string): boolean {
  return (activeChatroomScopeDepth.get(chatroomId) ?? 0) > 0;
}
export function createChatroomScopeBarrier() {
  return {
    acquire: async (chatroomId: string) => {
      activeChatroomScopeDepth.set(chatroomId, (activeChatroomScopeDepth.get(chatroomId) ?? 0) + 1);
      return () => {
        const next = (activeChatroomScopeDepth.get(chatroomId) ?? 1) - 1;
        if (next <= 0) activeChatroomScopeDepth.delete(chatroomId);
        else activeChatroomScopeDepth.set(chatroomId, next);
      };
    },
  };
}
// fallow-ignore-next-line unused-export
export function resetChatroomScopeBarrierForTests(): void {
  activeChatroomScopeDepth.clear();
}
// fallow-ignore-next-line unused-export
export function createStopAgentTargetsDeps(args: {
  apm: AgentProcessManager;
  confirmedDeps: ConfirmedStopAdapterDeps;
}): StopAgentTargetsDeps {
  const confirmed = createStopAgentConfirmedDeps(args.confirmedDeps);
  return {
    ...confirmed,
    machineId: args.confirmedDeps.machineId,
    stopTimeoutMs: SCOPE_TARGET_STOP_TIMEOUT_MS,
    barrier: createChatroomScopeBarrier(),
    buildRevisionKey: (target) =>
      buildExitedLifecycleFact(
        {
          sessionId: args.confirmedDeps.sessionId,
          machineId: args.confirmedDeps.machineId,
          chatroomId: target.chatroomId,
          role: target.role,
          pid: target.pid,
          stopReason: 'user.stop',
          agentHarness: target.agentHarness,
        },
        args.confirmedDeps.clock.now()
      ).revisionKey,
  };
}
// Reason: only the stop-command tests call the role-scoped pipeline; production enters through the
// stop command handler.
// fallow-ignore-next-line complexity, unused-export
export async function runRoleScopedStop(args: {
  apm: AgentProcessManager;
  confirmedDeps: ConfirmedStopAdapterDeps;
  chatroomId: string;
  role: string;
  reason: AgentStopReason;
  workingDir?: string | undefined;
}) {
  // Claim stop intent before discovering targets (which performs async I/O),
  // so task activation cannot win the race while the stop command is prepared.
  args.apm.markStopIntent(args.chatroomId, args.role, args.reason, undefined, args.workingDir);
  const deps = createStopAgentTargetsDeps(args);
  const discovered = await args.apm.discoverStopTargets(args.chatroomId);
  const scopeDir = args.workingDir ? normalizeWorkingDirForLookup(args.workingDir) : undefined;
  const targets = discovered.filter(
    (target) =>
      normalizeAgentStopRole(target.role) === normalizeAgentStopRole(args.role) &&
      (scopeDir === undefined ||
        (target.workingDir !== undefined &&
          normalizeWorkingDirForLookup(target.workingDir) === scopeDir))
  );
  // Slots are keyed by their raw launch spelling; claim intent on each matched
  // slot's own key so a spelling difference (e.g. trailing slash) cannot leave
  // a running slot unmarked.
  for (const target of targets) {
    if (target.workingDir !== undefined && target.workingDir !== args.workingDir)
      args.apm.markStopIntent(
        args.chatroomId,
        args.role,
        args.reason,
        target.pid,
        target.workingDir
      );
  }
  return stopAgentTargets(deps, {
    chatroomId: args.chatroomId,
    scope: { kind: 'agent', role: args.role },
    reason: args.reason,
    targets,
  });
}
