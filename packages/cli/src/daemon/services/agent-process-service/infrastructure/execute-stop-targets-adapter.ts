import {
  buildAgentStopRevisionKey,
  normalizeAgentStopRole,
} from '@workspace/shared/domain/agent-stop-command';

import type { AgentProcessManager } from './agent-process-manager.js';
import {
  createStopAgentConfirmedDeps,
  type ConfirmedStopAdapterDeps,
} from './stop-agent-confirmed-adapter.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import { normalizeWorkingDirForLookup } from '../../../../infrastructure/services/workspace/normalize-working-dir.js';
import { buildExitedLifecycleFact } from '../../../domain/entities/agent-lifecycle-fact.js';
import type {
  AgentStopReason,
  AgentStopTargetDescriptor,
} from '../../../domain/entities/agent-stop.js';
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
// fallow-ignore-next-line complexity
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

export function createStopAgentTargetsDepsForCommand(args: {
  apm: AgentProcessManager;
  confirmedDeps: ConfirmedStopAdapterDeps;
  stopCommandId: string;
}): StopAgentTargetsDeps {
  const base = createStopAgentTargetsDeps(args);
  return {
    ...base,
    buildRevisionKey: (target) =>
      buildAgentStopRevisionKey({ stopCommandId: args.stopCommandId, targetKey: target.targetKey }),
  };
}

// fallow-ignore-next-line complexity
export async function runExactTargetsStop(args: {
  apm: AgentProcessManager;
  confirmedDeps: ConfirmedStopAdapterDeps;
  stopCommandId: string;
  chatroomId: string;
  targets: AgentStopTargetDescriptor[];
  reason: AgentStopReason;
}) {
  // A marked stop proves each captured target individually; an uncertain OS
  // probe must fail the proof rather than look like an absent process.
  const deps = createStopAgentTargetsDepsForCommand({
    ...args,
    confirmedDeps: { ...args.confirmedDeps, strictLiveness: true },
  });
  const targets = args.targets.map((target) => ({
    ...target,
    agentHarness: target.agentHarness as AgentHarness,
  }));

  // Serialize by the raw slot directory. Two descriptors for the same physical
  // slot must not race each other through stop intent and termination.
  const groups = new Map<string, AgentStopTargetDescriptor[]>();
  for (const target of targets) {
    const key = `${normalizeAgentStopRole(target.role)}|${target.workingDir ?? ''}`;
    const group = groups.get(key);
    if (group) group.push(target);
    else groups.set(key, [target]);
  }

  const combined = {
    targets: [] as Awaited<ReturnType<typeof stopAgentTargets>>['targets'],
    failures: [] as Awaited<ReturnType<typeof stopAgentTargets>>['failures'],
  };
  for (const group of groups.values()) {
    const result = await stopAgentTargets(deps, {
      chatroomId: args.chatroomId,
      scope: { kind: 'chatroom' },
      reason: args.reason,
      targets: group,
    });
    combined.targets.push(...result.targets);
    combined.failures.push(...result.failures);
  }
  return combined;
}
