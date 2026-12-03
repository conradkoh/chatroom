import { readTopFavouriteForRole } from './agent-favourite-read';
import {
  AGENT_OPERATION_BUDGET,
  assertPairBudget,
  takeWithinLimit,
} from './agent-operation-limits';
import { buildWorkspaceLabelMap, loadWorkspaceMachines } from './agent-workspace-labels';
import { resolveAgentHarnessAvailability } from './assert-agent-harness-available';
import { requestAgentRestart } from './request-agent-restart';
import { requestChatroomWorkspaceAgentStop } from './request-chatroom-workspace-agent-stop';
import { buildAgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
  type HarnessAvailability,
} from './resolve-workspace-agent-config';
import { startAgentFromCurrentWorkspaceConfig } from './start-agent-from-current-config';
import { findTeamSwitchStop } from './team-switch-stop';
import type { FavoriteSlot } from './top-agent-favorites';
import {
  buildLiveStartSet,
  loadLiveStartCommandRows,
  type LiveStartSet,
} from './workspace-live-start';
import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode } from '../../entities/agent';
import { USER_ROLE } from '../../entities/team';
import { getTeamStructure } from '../../entities/team-presets';
import { isActiveWorkspace } from '../../entities/workspace';
import {
  getActiveTeamStructure,
  toAssignmentToken,
  type ActiveTeamStructure,
  type AssignmentToken,
} from '../team/active-team-structure';

export type ChatroomAgentOperation = 'start' | 'stop' | 'restart';

export interface ChatroomAgentOperationResult {
  operation: ChatroomAgentOperation;
  requested: { role?: string; workspaceId?: Id<'chatroom_workspaces'>; machineId?: string }[];
  skipped: { role?: string; workspaceId?: Id<'chatroom_workspaces'>; reason: string }[];
  failed: { role?: string; workspaceId?: Id<'chatroom_workspaces'>; error: string }[];
  commandIds: Id<'chatroom_machineCommandInbox'>[];
  /** Present for operation `start` only. */
  startReport?: StartReport | undefined;
}

export type PermanentStartSlot = FavoriteSlot &
  (
    | {
        outcome: 'requested';
        commandId: Id<'chatroom_machineCommandInbox'>;
        deduplicated: boolean;
      }
    | { outcome: 'already_online' }
    | { outcome: 'not_requested'; reason: AgentConfigReason }
  );

export type StartReport =
  | { outcome: 'stale_team'; activeTeam: AssignmentToken | null }
  | { outcome: 'complete'; workspaceCount: number; permanent: PermanentStartSlot[] };

// fallow-ignore-next-line complexity
export async function requestChatroomAgentOperation(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    operation: ChatroomAgentOperation;
    requestedBy: Id<'users'>;
    finalizeChatroom?: boolean;
    expectedTeam?: AssignmentToken | undefined;
  }
): Promise<ChatroomAgentOperationResult> {
  if (input.operation === 'stop') {
    const stopped = await requestChatroomWorkspaceAgentStop(ctx, input);
    return {
      operation: input.operation,
      requested: stopped.commands.map(({ machineId, workingDir }) => ({ machineId, workingDir })),
      skipped: [],
      failed: [],
      commandIds: stopped.commandIds,
    };
  }

  const room = await ctx.db.get('chatroom_rooms', input.chatroomId);
  const activeTeam = await getActiveTeamStructure(ctx, input.chatroomId);
  if (!room || !activeTeam) {
    const startReport: StartReport | undefined =
      input.operation === 'start' ? { outcome: 'stale_team', activeTeam: null } : undefined;
    return {
      operation: input.operation,
      requested: [],
      skipped: [],
      failed: [],
      commandIds: [],
      ...(startReport ? { startReport } : {}),
    };
  }

  if (input.operation === 'start' && input.expectedTeam) {
    const token = toAssignmentToken(activeTeam);
    if (
      token?.teamStructureId !== input.expectedTeam.teamStructureId ||
      token?.updatedAt !== input.expectedTeam.updatedAt
    ) {
      return {
        operation: input.operation,
        requested: [],
        skipped: [],
        failed: [],
        commandIds: [],
        startReport: { outcome: 'stale_team', activeTeam: token },
      };
    }
  }

  const team = getTeamStructure({
    teamId: activeTeam.teamStructureId,
    persistedRoles: room.teamRoles ?? null,
    persistedEntryPoint: room.teamEntryPoint ?? null,
  });
  const roles = team.roles;
  const workspaceRows = await takeWithinLimit(
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId)),
    AGENT_OPERATION_BUDGET.workspaces,
    'workspace'
  );
  const workspaces = workspaceRows.filter((workspace) => isActiveWorkspace(workspace.removedAt));
  // Bound the fan-out before any write: an oversize room is an expected typed
  // outcome, not a half-written batch.
  assertPairBudget(
    workspaces.length,
    roles.filter((definition) => definition.role.trim().toLowerCase() !== USER_ROLE).length
  );
  const machines = await loadWorkspaceMachines(ctx, workspaces);
  const labels = buildWorkspaceLabelMap(workspaces, machines);
  const availability = new Map<string, HarnessAvailability>();

  const result: ChatroomAgentOperationResult = {
    operation: input.operation,
    requested: [],
    skipped: [],
    failed: [],
    commandIds: [],
  };

  if (input.operation === 'start') {
    const statusRows = await takeWithinLimit(
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId)),
      AGENT_OPERATION_BUDGET.statusRows,
      'status row'
    );
    // One aggregate inbox preflight across every target machine and status.
    // Overflow is the typed limit error before any pair is admitted; the same
    // bounded rows drive both the already-starting decision and command dedup.
    const liveCommandRows = await loadLiveStartCommandRows(ctx, {
      machineIds: workspaces.map((workspace) => workspace.machineId),
    });
    const liveStarts = buildLiveStartSet(liveCommandRows, input.chatroomId);
    const permanent = await startAllPermanentRoles(ctx, {
      chatroomId: input.chatroomId,
      activeTeam,
      teamId: team.teamId,
      roles,
      workspaces,
      machines,
      labels,
      availability,
      statusRows,
      liveStarts,
      liveCommandRows,
      requestedBy: input.requestedBy,
      result,
    });
    result.startReport = { outcome: 'complete', workspaceCount: workspaces.length, permanent };
    return result;
  }

  // Restart keeps the existing configuration/ownership rules.
  await restartConfiguredRoles(ctx, {
    chatroomId: input.chatroomId,
    teamStructureId: activeTeam.teamStructureId,
    teamId: team.teamId,
    roles,
    workspaces,
    requestedBy: input.requestedBy,
    result,
  });
  return result;
}

interface StartAllInput {
  chatroomId: Id<'chatroom_rooms'>;
  activeTeam: ActiveTeamStructure;
  teamId: string;
  roles: ReturnType<typeof getTeamStructure>['roles'];
  workspaces: Doc<'chatroom_workspaces'>[];
  machines: Map<string, Doc<'chatroom_machines'>>;
  labels: Map<Id<'chatroom_workspaces'>, string>;
  availability: Map<string, HarnessAvailability>;
  /** The room status table read once per operation, shared by every pair. */
  statusRows: readonly Doc<'chatroom_agentRoleStatusReadModel'>[];
  /** Bounded live start/restart set for these machines. */
  liveStarts: LiveStartSet;
  /** The same bounded rows, carried into command dedup. */
  liveCommandRows: readonly Doc<'chatroom_machineCommandInbox'>[];
  requestedBy: Id<'users'>;
  result: ChatroomAgentOperationResult;
}

/**
 * Sequential workspace-then-team-role classification. Every permanent pair is
 * classified exactly once; optional roles still start when configured but are
 * never listed in the report.
 */
// fallow-ignore-next-line complexity
async function startAllPermanentRoles(
  ctx: MutationCtx,
  input: StartAllInput
): Promise<PermanentStartSlot[]> {
  const permanent: PermanentStartSlot[] = [];
  const stopPending = (await findTeamSwitchStop(ctx, { chatroomId: input.chatroomId })) !== null;
  const commandIds = new Set<Id<'chatroom_machineCommandInbox'>>();

  for (const workspace of input.workspaces) {
    const machine = input.machines.get(workspace.machineId) ?? null;
    const harnesses = machine
      ? await availabilityFor(ctx, input.chatroomId, workspace.machineId, input.availability)
      : { harnesses: [] as string[] };
    const machineForTarget = machine;
    for (const definition of input.roles) {
      const role = definition.role;
      if (role.trim().toLowerCase() === USER_ROLE) continue;
      const context = { role, workspaceId: workspace._id };
      const slotBase = {
        workspaceId: workspace._id,
        workspaceLabel: input.labels.get(workspace._id) ?? workspace.workingDir,
        role,
      };

      if (stopPending) {
        const reason: AgentConfigReason = {
          code: 'team_stop_pending',
          message: 'A team switch is waiting for the previous agents to stop.',
        };
        input.result.skipped.push({ ...context, reason: reason.message });
        if (!definition.optional) permanent.push({ ...slotBase, outcome: 'not_requested', reason });
        continue;
      }

      const target = await buildAgentConfigTarget(ctx, {
        chatroomId: input.chatroomId,
        teamStructureId: input.activeTeam.teamStructureId,
        teamId: input.teamId,
        role,
        workspace,
      });
      const started = await startAgentFromCurrentWorkspaceConfig(ctx, {
        chatroomId: input.chatroomId,
        workspaceId: workspace._id,
        role,
        requestedBy: input.requestedBy,
        target,
        machine: machineForTarget,
        availability: harnesses,
        statusRows: input.statusRows,
        liveStarts: input.liveStarts,
        dedupCandidates: input.liveCommandRows,
      });

      if (started.status === 'started') {
        input.result.requested.push({ ...context, machineId: started.machineId });
        addCommandId(commandIds, started.commandId);
        if (!definition.optional) {
          permanent.push({
            ...slotBase,
            outcome: 'requested',
            commandId: started.commandId,
            deduplicated: started.deduplicated,
          });
        }
        continue;
      }

      if (started.status === 'already_online') {
        input.result.requested.push({
          ...context,
          machineId: started.machineId ?? workspace.machineId,
        });
        if (!definition.optional) permanent.push({ ...slotBase, outcome: 'already_online' });
        continue;
      }

      const reason =
        started.code === 'no_saved_configuration'
          ? await explainMissingSnapshot(ctx, {
              chatroomId: input.chatroomId,
              teamStructureId: input.activeTeam.teamStructureId,
              teamId: input.teamId,
              role,
              workspace,
              machine,
              harnesses,
              requestedBy: input.requestedBy,
            })
          : {
              code: started.code ?? ('no_saved_configuration' as const),
              message: started.reason,
            };
      input.result.skipped.push({ ...context, reason: reason.message });
      if (!definition.optional) permanent.push({ ...slotBase, outcome: 'not_requested', reason });
    }
  }

  input.result.commandIds.push(...commandIds);
  return permanent;
}

/**
 * A missing snapshot is explained by the role's first favourite: none, an
 * uninstalled harness, an unavailable model, or a usable favourite awaiting
 * confirmation. The second-ranked favourite is never consulted.
 */
async function explainMissingSnapshot(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    teamStructureId: string;
    teamId: string;
    role: string;
    workspace: Doc<'chatroom_workspaces'>;
    machine: Doc<'chatroom_machines'> | null;
    harnesses: HarnessAvailability;
    requestedBy: Id<'users'>;
  }
): Promise<AgentConfigReason> {
  const favourite = await readTopFavouriteForRole(ctx, {
    userId: input.requestedBy,
    machineId: input.workspace.machineId,
    teamId: input.teamId,
    role: input.role,
  });
  if (!favourite) {
    return {
      code: 'no_favourite',
      message: `No favourite is configured for ${input.role} in this team on this machine`,
    };
  }
  if (!input.machine) {
    return {
      code: 'workspace_machine_unavailable',
      message: `Machine ${input.workspace.machineId} is not registered`,
    };
  }
  const target = await buildAgentConfigTarget(ctx, {
    chatroomId: input.chatroomId,
    teamStructureId: input.teamStructureId,
    teamId: input.teamId,
    role: input.role,
    workspace: input.workspace,
  });
  const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
    target,
    proposed: favourite,
    requestedBy: input.requestedBy,
    machine: input.machine,
    availability: input.harnesses,
  });
  if (proposed.usable) {
    return {
      code: 'no_saved_configuration',
      message: `No saved launch configuration; confirm the favourite to configure ${input.role}`,
    };
  }
  return proposed.reason;
}

/** Restart fan-out for configured roles, preserving the legacy result arrays. */
// fallow-ignore-next-line complexity
async function restartConfiguredRoles(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    teamStructureId: string;
    teamId: string;
    roles: ReturnType<typeof getTeamStructure>['roles'];
    workspaces: Doc<'chatroom_workspaces'>[];
    requestedBy: Id<'users'>;
    result: ChatroomAgentOperationResult;
  }
): Promise<void> {
  for (const workspace of input.workspaces) {
    for (const { role } of input.roles) {
      if (role.trim().toLowerCase() === USER_ROLE) continue;
      const context = { role, workspaceId: workspace._id };
      try {
        const target = await buildAgentConfigTarget(ctx, {
          chatroomId: input.chatroomId,
          teamStructureId: input.teamStructureId,
          teamId: input.teamId,
          role,
          workspace,
        });
        const launch = target.previous;
        const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
          target,
          requestedBy: input.requestedBy,
        });
        if (!saved.usable || !launch) {
          input.result.skipped.push({
            ...context,
            reason: saved.usable
              ? 'Saved launch configuration is incomplete'
              : saved.reason.message,
          });
          continue;
        }
        const machine = saved.machine;
        if (
          machine.machineId !== workspace.machineId ||
          normalizeWorkingDir(launch.workingDir) !== normalizeWorkingDir(workspace.workingDir)
        ) {
          input.result.skipped.push({
            ...context,
            reason: 'Saved launch configuration is not for this workspace',
          });
          continue;
        }
        const restarted = await requestAgentRestart(
          ctx,
          {
            chatroomId: input.chatroomId,
            workspaceId: workspace._id,
            role,
            requestedBy: input.requestedBy,
            request: {
              reason: AgentStartReasonCode.USER_RESTART,
              overrides: {
                machineId: launch.machineId,
                model: launch.model,
                agentHarness: launch.agentHarness,
                workingDir: launch.workingDir,
              },
            },
          },
          machine
        );
        if (restarted.status === 'requested') {
          input.result.requested.push({ ...context, machineId: launch.machineId });
        } else {
          input.result.skipped.push({ ...context, reason: restarted.reason });
        }
      } catch (error) {
        input.result.failed.push({
          ...context,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

function addCommandId(
  set: Set<Id<'chatroom_machineCommandInbox'>>,
  id: Id<'chatroom_machineCommandInbox'>
): void {
  set.add(id);
}

async function availabilityFor(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  cache: Map<string, HarnessAvailability>
): Promise<HarnessAvailability> {
  const cached = cache.get(machineId);
  if (cached) return cached;
  const value = await resolveAgentHarnessAvailability(ctx, { chatroomId, machineId });
  const entry = { harnesses: value.harnesses };
  cache.set(machineId, entry);
  return entry;
}
