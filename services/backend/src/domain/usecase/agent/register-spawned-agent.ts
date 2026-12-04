// fallow-ignore-file code-duplication
import { authorizeAgentStart } from './authorize-agent-start';
import type { AuthorizeAgentStartReason } from './authorize-agent-start';
import type { RoleStatusDropReason } from './project-agent-role-status-read-model';
import { recordAgentSpawnedState } from './record-agent-spawned-state';
import type { RoomOwnerMachineScope } from './room-owner-machine';
import type { LifecycleOutboxOrder } from './team-switch-observation';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type {
  AgentLaunchConfiguration,
  CurrentSpawnedFact,
  LegacySpawnedFact,
} from '../../../../convex/validators/agent_lifecycle_fact';

type SpawnRegistrationInput<F> = {
  fact: F;
  scope: RoomOwnerMachineScope;
  outboxOrder?: LifecycleOutboxOrder | undefined;
};

export type RegisterSpawnedAgentResult =
  | { accepted: true }
  | { accepted: false; reason: AuthorizeAgentStartReason | RoleStatusDropReason };

/**
 * Current spawn registration: the fact's exact configuration is the wire
 * contract. Authorization resolves the snapshot document once; the writer
 * forwards that same document and the unchanged configuration.
 */
// fallow-ignore-next-line complexity
export async function registerSpawnedAgentIfAuthorized(
  ctx: MutationCtx,
  input: SpawnRegistrationInput<CurrentSpawnedFact>
): Promise<RegisterSpawnedAgentResult> {
  const { fact, scope, outboxOrder } = input;
  const machineId = scope.machine.machineId;
  const authorization = await authorizeAgentStart(ctx, {
    purpose: 'current_spawn',
    chatroomId: fact.chatroomId,
    role: fact.role,
    machineId,
    scope,
    configuration: fact.configuration,
  });
  if (!authorization.allowed) return { accepted: false, reason: authorization.reason };

  const result = await recordAgentSpawnedState(ctx, {
    chatroomId: fact.chatroomId,
    role: fact.role,
    pid: fact.pid,
    ...(fact.reason === undefined ? {} : { reason: fact.reason }),
    ...(fact.harnessSessionId === undefined ? {} : { harnessSessionId: fact.harnessSessionId }),
    revisionKey: fact.revisionKey,
    emittedAt: fact.emittedAt,
    configuration: fact.configuration,
    machineId,
    launchRequest: authorization.launchRequest,
    outboxOrder,
  });
  if (!result.applied) return { accepted: false, reason: result.reason };
  return { accepted: true };
}

/**
 * Legacy compatibility boundary: a decoded pre-2B fact carries no
 * configuration, so authorization selects the snapshot under the existing
 * compatibility guards and this function derives the writer configuration from
 * that one resolved document.
 */
// fallow-ignore-next-line complexity
export async function registerLegacySpawnedAgent(
  ctx: MutationCtx,
  input: SpawnRegistrationInput<LegacySpawnedFact>
): Promise<RegisterSpawnedAgentResult> {
  const { fact, scope, outboxOrder } = input;
  const machineId = scope.machine.machineId;
  const authorization = await authorizeAgentStart(ctx, {
    purpose: 'legacy_spawn',
    chatroomId: fact.chatroomId,
    role: fact.role,
    machineId,
    scope,
  });
  if (!authorization.allowed) return { accepted: false, reason: authorization.reason };

  const launchRequest = authorization.launchRequest;
  const configuration: AgentLaunchConfiguration = {
    agentHarness: launchRequest.agentHarness,
    model: fact.model ?? launchRequest.model,
    workingDir: launchRequest.workingDir,
    binding: {
      snapshotId: launchRequest._id,
      requestId: launchRequest.requestId,
      workspaceId: authorization.workspaceId,
    },
  };

  const result = await recordAgentSpawnedState(ctx, {
    chatroomId: fact.chatroomId,
    role: fact.role,
    pid: fact.pid,
    ...(fact.reason === undefined ? {} : { reason: fact.reason }),
    ...(fact.harnessSessionId === undefined ? {} : { harnessSessionId: fact.harnessSessionId }),
    revisionKey: fact.revisionKey,
    emittedAt: fact.emittedAt,
    configuration,
    machineId,
    launchRequest,
    outboxOrder,
  });
  if (!result.applied) return { accepted: false, reason: result.reason };
  return { accepted: true };
}
