/**
 * Use case: switch a chatroom's active team structure.
 *
 * A real switch is a lifecycle operation: it records a durable room-wide stop
 * for every registered owner machine, activates the target team with a
 * monotonic assignment token, purges departed-role projections, marks retained
 * live rows as stopping, and reroutes in-flight tasks to the new entry point.
 * It deliberately starts nothing: the new team waits for an explicit start.
 *
 * The physical stop completes later, on an authenticated daemon shutdown fact.
 * While that marked stop is outstanding, starts, restart authorization and task
 * claims for the room are refused (see `team-switch-stop.ts`).
 */

import { ConvexError } from 'convex/values';

import {
  getActiveTeamStructure,
  toAssignmentToken,
  upsertActiveTeamStructure,
} from './active-team-structure';
import type { AssignmentToken } from './active-team-structure';
import {
  applyTrioFavouriteCarryover,
  planTrioFavouriteCarryover,
  type TrioFavouriteCarryoverWrite,
} from './trio-favourite-carryover';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT } from '../../entities/agent-model-preset';
import { getTeamStructure } from '../../entities/team-presets';
import { AGENT_OPERATION_BUDGET, operationLimitError } from '../agent/agent-operation-limits';
import {
  planChatroomTeamSwitchStop,
  requestChatroomWorkspaceAgentStop,
} from '../agent/request-chatroom-workspace-agent-stop';
import { reassignInFlightTasksOnTeamSwitch } from '../task/release-tasks-on-agent-exit';

export type SwitchConfirmation = 'if-idle' | 'confirmed' | 'explicit';

export interface ConfirmContext {
  activeTeam: AssignmentToken | null;
  hadRunningOrStarting: boolean;
  activeAgentCount: number;
}

export type UpdateTeamResult =
  | (ConfirmContext & { outcome: 'confirmation_required' | 'conflict' | 'unchanged' })
  | (ConfirmContext & {
      outcome: 'switched';
      activeTeam: AssignmentToken;
      commandIds: Id<'chatroom_machineCommandInbox'>[];
      unavailableMachineCount: number;
      reassignedTaskCount: number;
    });

export interface UpdateTeamInput {
  chatroomId: Id<'chatroom_rooms'>;
  userId: Id<'users'>;
  teamStructureId: string;
  confirmation?: SwitchConfirmation | undefined;
  /** undefined = no expectation; null = expect the room to be unassigned. */
  expectedTeam?: AssignmentToken | null | undefined;
}

type RetainedRowStatus = 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';

const RETAINED_LIVE_STATUSES: ReadonlySet<RetainedRowStatus> = new Set([
  'starting',
  'waiting',
  'working',
  'stopping',
]);

function noOpContext(activeTeam: AssignmentToken | null): ConfirmContext {
  return { activeTeam, hadRunningOrStarting: false, activeAgentCount: 0 };
}

// fallow-ignore-next-line complexity
function tokenMatches(
  expected: AssignmentToken | null | undefined,
  current: AssignmentToken | null
): boolean {
  if (expected === undefined) return true;
  if (expected === null) return current === null;
  if (current === null) return false;
  return (
    expected.teamStructureId === current.teamStructureId && expected.updatedAt === current.updatedAt
  );
}

// fallow-ignore-next-line complexity
export async function updateTeam(
  ctx: MutationCtx,
  input: UpdateTeamInput
): Promise<UpdateTeamResult> {
  const room = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (!room) throw new Error(`Chatroom ${input.chatroomId} not found`);

  const previous = await getActiveTeamStructure(ctx, input.chatroomId);
  const currentToken = toAssignmentToken(previous);

  // 1. Same target as active is a no-op, including a retry after a commit and
  //    a confirmed call carrying a stale token.
  if (currentToken?.teamStructureId === input.teamStructureId) {
    return { outcome: 'unchanged', ...noOpContext(currentToken) };
  }

  const confirmation: SwitchConfirmation = input.confirmation ?? 'explicit';
  if (confirmation === 'confirmed' && input.expectedTeam === undefined) {
    throw new ConvexError({
      code: 'VALIDATION_ERROR',
      message: 'A confirmed team switch requires the assignment token it was confirmed against.',
    });
  }

  // Compare the expected token before any write. A stale token means the
  // operator confirmed a different assignment than the room now holds.
  if (!tokenMatches(input.expectedTeam, currentToken)) {
    return { outcome: 'conflict', ...noOpContext(currentToken) };
  }

  const structure = getTeamStructure({ teamId: input.teamStructureId });
  const previousStructure = previous
    ? getTeamStructure({ teamId: previous.teamStructureId })
    : null;
  const isTrioToTrioV2Switch =
    previousStructure?.teamId === 'trio' && structure.teamId === 'trio-v2';

  // 2. Preflight reads. These also bound the switch's mutation budget.
  const plan = await planChatroomTeamSwitchStop(ctx, {
    chatroomId: input.chatroomId,
    previousTeamStructureId: previous?.teamStructureId,
  });

  if (confirmation === 'if-idle' && plan.hadRunningOrStarting) {
    return {
      outcome: 'confirmation_required',
      activeTeam: currentToken,
      hadRunningOrStarting: true,
      activeAgentCount: plan.activeAgentCount,
    };
  }

  // Validate the pre-switch task set before writes; the reroute binds to this
  // exact set so it cannot silently touch a different task.
  const validatedTaskIds: Id<'chatroom_tasks'>[] = [];
  for (const status of ['acknowledged', 'in_progress', 'pending'] as const) {
    const remaining = AGENT_OPERATION_BUDGET.activeTasks - validatedTaskIds.length;
    // Bound each status at the remaining allowance: an extreme historical queue
    // becomes the typed error instead of a full collection.
    const tasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', input.chatroomId).eq('status', status)
      )
      .take(remaining + 1);
    if (tasks.length > remaining) throw operationLimitError('active task');
    validatedTaskIds.push(...tasks.map((task) => task._id));
  }

  // Plan the Trio to Trio v2 favourite copy before any write. A budget overflow
  // throws here and leaves the room on Trio with no favourite changed.
  const favouriteCarryover: TrioFavouriteCarryoverWrite[] = isTrioToTrioV2Switch
    ? await planTrioFavouriteCarryover(ctx, room.ownerId)
    : [];

  // 3. Record the stop intent first so the assignment is never active without
  //    a durable barrier for the previous team's processes.
  const stop = await requestChatroomWorkspaceAgentStop(ctx, {
    chatroomId: input.chatroomId,
    scope: 'team-switch',
    plan,
  });

  // 4. Activate the target with a strictly monotonic token. Carry forward only
  //    the watermarks of this switch's target machines.
  const updatedAt = Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);
  const previousFloors = new Map(
    (previous?.teamStopWatermarks ?? []).map((mark) => [mark.machineId, mark])
  );
  const teamStopWatermarks = plan.registeredMachineIds.flatMap((machineId) => {
    const floor = previousFloors.get(machineId);
    // Preserve the complete prior entry, including its causal position.
    return floor === undefined ? [] : [floor];
  });
  const active = await upsertActiveTeamStructure(ctx, {
    chatroomId: input.chatroomId,
    teamStructureId: structure.teamStructureId,
    updatedBy: input.userId,
    updatedAt,
    teamStopWatermarks,
  });

  // The preset selection is per chatroom and per team kind. A real switch
  // clears it: no preset is applied, and no agent starts. Bounded fan-out; a
  // row beyond the bound still resolves as "No preset" once its preset is gone.
  const presetSelections = await ctx.db
    .query('chatroom_agentModelPresetSelections')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .take(AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT);
  for (const selection of presetSelections) {
    await ctx.db.delete('chatroom_agentModelPresetSelections', selection._id);
  }

  // 5. Prune departed roles, clear unavailable machines' stale projections,
  //    and mark retained live rows as stopping.
  const memberRoles = new Set(structure.roles.map(({ role }) => role.toLowerCase()));
  const unavailableMachines = new Set(plan.unavailableMachineIds);
  const workspaceMachineById = new Map(
    plan.workspaces.map((workspace) => [workspace._id, workspace.machineId])
  );
  for (const row of plan.statusRows) {
    const departed = !memberRoles.has(row.role.trim().toLowerCase());
    const unavailableMachine =
      row.machineId !== undefined && unavailableMachines.has(row.machineId);
    if (departed || unavailableMachine) {
      await ctx.db.delete('chatroom_agentRoleStatusReadModel', row._id);
      continue;
    }
    if (RETAINED_LIVE_STATUSES.has(row.status)) {
      // Legacy rows may omit the machine id. Resolve it through the row's own
      // workspace so the daemon's completion can reconcile it; a row whose
      // machine cannot be resolved would stay stuck in `stopping` and refuse
      // every later start, so remove the stale projection instead.
      let machineId = row.machineId;
      if (machineId === undefined) {
        machineId =
          row.workspaceId === undefined ? undefined : workspaceMachineById.get(row.workspaceId);
        if (machineId === undefined || unavailableMachines.has(machineId)) {
          await ctx.db.delete('chatroom_agentRoleStatusReadModel', row._id);
          continue;
        }
      }
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', row._id, {
        status: 'stopping',
        activeWork: undefined,
        ...(row.machineId === undefined ? { machineId } : {}),
      });
    }
  }

  // 6. Reroute in-flight work to the new entry point. No daemon nudge: the
  //    switch itself must not start anything.
  const reassignedTaskCount = await reassignInFlightTasksOnTeamSwitch(ctx, input.chatroomId, {
    validatedTaskIds,
  });

  // 7. Copy mapped Trio favourites into empty Trio v2 scopes and record the
  //    owner's one-time answer. The transaction keeps the switch atomic with
  //    the copy: any throw rolls every write back.
  if (isTrioToTrioV2Switch) {
    await applyTrioFavouriteCarryover(ctx, room.ownerId, favouriteCarryover, updatedAt);
    if (room.trioMigrationAnsweredAt === undefined) {
      await ctx.db.patch('chatroom_rooms', room._id, { trioMigrationAnsweredAt: updatedAt });
    }
  }

  return {
    outcome: 'switched',
    activeTeam: { teamStructureId: active.teamStructureId, updatedAt: active.updatedAt },
    commandIds: stop.commandIds,
    unavailableMachineCount: plan.unavailableMachineIds.length,
    reassignedTaskCount,
    hadRunningOrStarting: plan.hadRunningOrStarting,
    activeAgentCount: plan.activeAgentCount,
  };
}
