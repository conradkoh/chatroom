// fallow-ignore-file code-duplication
import {
  AGENT_OPERATION_BUDGET,
  operationLimitError,
  takeWithinLimit,
} from './agent-operation-limits';
import { listLastSentLaunchRequestsForChatroom } from './get-last-sent-launch-request';
import { authorizeRoomOwnerMachine, isMachineOwnedByUser } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { isActiveWorkspace } from '../../entities/workspace';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';
import { listActiveWorkspaces } from '../workspace/list-active-workspaces';

const LIVE_ROLES = new Set(['starting', 'waiting', 'working']);

/**
 * Confirmation slot identity: normalized role, machine and directory. A status
 * row (workspace-scoped or legacy) and a queued command for the same physical
 * slot must produce exactly one key.
 */
function slotKey(role: string, machineId: string, workingDir: string): string {
  return `${role.trim().toLowerCase()}|${machineId}|${normalizeWorkingDir(workingDir)}`;
}

/** True when a status row holds a live or still-pid process the switch must stop. */
function isLiveSwitchRow(row: Doc<'chatroom_agentRoleStatusReadModel'>): boolean {
  const live = LIVE_ROLES.has(row.status);
  const pidOutsideStopping = row.observedPid !== undefined && row.status !== 'stopping';
  return live || pidOutsideStopping;
}

/** The physical slot key of one status row, resolving its workspace when it has one. */
// fallow-ignore-next-line complexity
function liveSlotKey(
  row: Doc<'chatroom_agentRoleStatusReadModel'>,
  workspacesById: ReadonlyMap<Id<'chatroom_workspaces'>, Doc<'chatroom_workspaces'>>
): string {
  const workspace = row.workspaceId === undefined ? undefined : workspacesById.get(row.workspaceId);
  return slotKey(
    row.role,
    workspace?.machineId ?? row.machineId ?? '',
    workspace?.workingDir ?? row.workingDir ?? ''
  );
}

/** Distinct physical slots with a live or still-pid process in the room's status rows. */
export function liveSwitchSlotKeys(
  statusRows: readonly Doc<'chatroom_agentRoleStatusReadModel'>[],
  workspacesById: ReadonlyMap<Id<'chatroom_workspaces'>, Doc<'chatroom_workspaces'>>
): Set<string> {
  const slots = new Set<string>();
  for (const row of statusRows) {
    if (!isLiveSwitchRow(row)) continue;
    slots.add(liveSlotKey(row, workspacesById));
  }
  return slots;
}

// fallow-ignore-next-line complexity
function addObservedMachineIds(
  target: Set<string>,
  sources: {
    launchRequests: readonly Doc<'chatroom_agentLastSentLaunchRequests'>[];
    statusRows: readonly Doc<'chatroom_agentRoleStatusReadModel'>[];
    participants: readonly Doc<'chatroom_participants'>[];
  }
): void {
  for (const request of sources.launchRequests) target.add(request.machineId);
  for (const status of sources.statusRows) if (status.machineId) target.add(status.machineId);
  for (const participant of sources.participants)
    if (participant.machineId) target.add(participant.machineId);
}

export interface TeamSwitchStopPlan {
  readonly workspaces: Doc<'chatroom_workspaces'>[];
  readonly statusRows: Doc<'chatroom_agentRoleStatusReadModel'>[];
  /** Every pending/processing inbox row read while bounding the command budget. */
  readonly commandRows: Doc<'chatroom_machineCommandInbox'>[];
  /** Machines owned by this room's owner; only these receive a barrier. */
  readonly registeredMachineIds: string[];
  /** Discovered machines that are missing or owned by someone else. */
  readonly unavailableMachineIds: string[];
  readonly hadRunningOrStarting: boolean;
  readonly activeAgentCount: number;
}

/**
 * Active workspaces, source-team snapshots, status rows and participants
 * identify stop targets. Without an assignment, include legacy room snapshots.
 * Bounds each read and throws the typed limit error before any write. Reused by
 * the switch transaction.
 */
// fallow-ignore-next-line complexity
export async function planChatroomTeamSwitchStop(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; previousTeamStructureId?: string | undefined }
): Promise<TeamSwitchStopPlan> {
  const room = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!room) throw new Error(`Chatroom ${args.chatroomId} not found`);

  const workspaceRows = await takeWithinLimit(
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    AGENT_OPERATION_BUDGET.workspaces,
    'workspace'
  );
  const workspaces = workspaceRows.filter((workspace) => isActiveWorkspace(workspace.removedAt));
  const workspaceById = new Map(workspaces.map((workspace) => [workspace._id, workspace]));

  const statusRows = await takeWithinLimit(
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    AGENT_OPERATION_BUDGET.statusRows,
    'status row'
  );
  const allLaunchRequests = await takeWithinLimit(
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    AGENT_OPERATION_BUDGET.snapshots,
    'launch snapshot'
  );
  // Only the source team's snapshots describe processes this switch stops.
  // An older team's leftover snapshot must not hold the room behind a
  // permanent barrier for a machine that is offline.
  const launchRequests =
    args.previousTeamStructureId === undefined
      ? allLaunchRequests
      : allLaunchRequests.filter(
          (request) => request.teamStructureId === args.previousTeamStructureId
        );
  const participants = await takeWithinLimit(
    ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    AGENT_OPERATION_BUDGET.participants,
    'participant'
  );

  const machineIds = new Set<string>();
  for (const workspace of workspaces) machineIds.add(workspace.machineId);
  addObservedMachineIds(machineIds, { launchRequests, statusRows, participants });

  // Resolve registration/ownership BEFORE reading any queue partition. A
  // foreign or unregistered machine has no authorized room claimant, so its
  // inbox is never read, cancelled or written.
  const registeredMachineIds: string[] = [];
  const unavailableMachineIds: string[] = [];
  for (const machineId of machineIds) {
    if (await isMachineOwnedByUser(ctx, { machineId, ownerId: room.ownerId }))
      registeredMachineIds.push(machineId);
    else unavailableMachineIds.push(machineId);
  }

  // Activity is room-wide: a role outside the source team still holds a process
  // the switch must stop. Only qualifying slots are counted; idle snapshots are
  // not agents, and a status row plus a queued start for the same physical slot
  // count once.
  const slots = liveSwitchSlotKeys(statusRows, workspaceById);
  let hadRunningOrStarting = slots.size > 0;

  // Pending/processing start or restart commands that are still live also count
  // as "starting" for the confirmation decision. The running total bounds all
  // target machines and both statuses together.
  const now = Date.now();
  const commandRows: Doc<'chatroom_machineCommandInbox'>[] = [];
  let examined = 0;
  // Only authorized machines contribute queued launches to confirmation and
  // cancellation. A foreign partition is never read.
  for (const machineId of registeredMachineIds) {
    for (const status of ['pending', 'processing'] as const) {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', status)
        )
        .take(AGENT_OPERATION_BUDGET.commands - examined + 1);
      examined += rows.length;
      if (examined > AGENT_OPERATION_BUDGET.commands) throw operationLimitError('command');
      commandRows.push(...rows);
      for (const row of rows) {
        if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart')
          continue;
        if (row.command.chatroomId !== args.chatroomId) continue;
        if (row.deadline <= now) continue;
        hadRunningOrStarting = true;
        slots.add(slotKey(row.command.role, machineId, row.command.workingDir));
      }
    }
  }

  return {
    workspaces,
    statusRows,
    commandRows,
    registeredMachineIds,
    unavailableMachineIds,
    hadRunningOrStarting,
    activeAgentCount: slots.size,
  };
}

// fallow-ignore-next-line complexity
export async function requestChatroomWorkspaceAgentStop(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    finalizeChatroom?: boolean;
    /** `team-switch` records one marked room-wide stop per registered owner machine. */
    scope?: 'team-switch' | undefined;
    /** New team entry point carried by the team-switch action. */
    teamSwitchEntryPointRole?: string | undefined;
    plan?: TeamSwitchStopPlan | undefined;
  }
): Promise<{
  commandIds: Id<'chatroom_machineCommandInbox'>[];
  commands: {
    commandId: Id<'chatroom_machineCommandInbox'>;
    machineId: string;
    workingDir?: string;
  }[];
}> {
  if (args.scope === 'team-switch') return requestTeamSwitchStops(ctx, args);
  return requestWorkspaceScopedStops(ctx, args);
}

// fallow-ignore-next-line complexity
async function requestTeamSwitchStops(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    teamSwitchEntryPointRole?: string | undefined;
    plan?: TeamSwitchStopPlan | undefined;
  }
): Promise<{
  commandIds: Id<'chatroom_machineCommandInbox'>[];
  commands: { commandId: Id<'chatroom_machineCommandInbox'>; machineId: string }[];
}> {
  const plan =
    args.plan ?? (await planChatroomTeamSwitchStop(ctx, { chatroomId: args.chatroomId }));

  const commandIds: Id<'chatroom_machineCommandInbox'>[] = [];
  const commands: { commandId: Id<'chatroom_machineCommandInbox'>; machineId: string }[] = [];

  // Drop pre-switch pending starts/restarts; keep processing rows so the
  // daemon's serial tail drains them before the stop. The planner already read
  // and bounded these rows, so this pass reuses them instead of re-reading.
  // A stream-numbered row is delivered in `seq` order before the stop, so it is
  // left in place: deleting it would leave a permanent stream gap.
  for (const row of plan.commandRows) {
    if (row.status !== 'pending') continue;
    if (row.seq !== undefined) continue;
    if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart') continue;
    if (row.command.chatroomId !== args.chatroomId) continue;
    await ctx.db.delete('chatroom_machineCommandInbox', row._id);
  }

  for (const machineId of plan.registeredMachineIds) {
    const existing = await findTeamSwitchStop(ctx, {
      chatroomId: args.chatroomId,
      machineId,
    });
    if (existing) {
      commandIds.push(existing._id);
      commands.push({ commandId: existing._id, machineId });
    } else {
      const commandId = await enqueueMachineCommand(ctx, {
        machineId,
        teamSwitchChatroomId: args.chatroomId,
        command: { type: 'agent.stop', chatroomId: args.chatroomId },
      });
      commandIds.push(commandId);
      commands.push({ commandId, machineId });
    }
    // The team-switch action carries the new entry point so this machine's
    // daemon reassigns its in-flight tasks and projects the new assignee.
    if (args.teamSwitchEntryPointRole !== undefined) {
      await enqueueMachineCommand(ctx, {
        machineId,
        command: {
          type: 'team_switch',
          chatroomId: args.chatroomId,
          entryPointRole: args.teamSwitchEntryPointRole,
        },
      });
    }
  }

  return { commandIds, commands };
}

// fallow-ignore-next-line complexity
async function requestWorkspaceScopedStops(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; finalizeChatroom?: boolean | undefined }
): Promise<{
  commandIds: Id<'chatroom_machineCommandInbox'>[];
  commands: {
    commandId: Id<'chatroom_machineCommandInbox'>;
    machineId: string;
    workingDir?: string;
  }[];
}> {
  const room = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!room) return { commandIds: [], commands: [] };

  const workspaces = await listActiveWorkspaces(ctx, args.chatroomId);

  const [launchRequests, statusRows, participants] = await Promise.all([
    listLastSentLaunchRequestsForChatroom(ctx, { chatroomId: args.chatroomId }),
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect(),
    ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect(),
  ]);
  const machineIds = new Set<string>();
  addObservedMachineIds(machineIds, { launchRequests, statusRows, participants });
  for (const workspace of workspaces) machineIds.add(workspace.machineId);

  if (machineIds.size === 0) {
    return { commandIds: [], commands: [] };
  }

  // The ordinary stop is still a daemon command for this room, so only the
  // owner's registered machines may receive it. A stale foreign-machine
  // reference is dropped rather than written to another user's inbox.
  const ownedMachineIds = new Set<string>();
  for (const machineId of machineIds) {
    if (await isMachineOwnedByUser(ctx, { machineId, ownerId: room.ownerId }))
      ownedMachineIds.add(machineId);
  }
  if (ownedMachineIds.size === 0) {
    return { commandIds: [], commands: [] };
  }

  const commandIds: Id<'chatroom_machineCommandInbox'>[] = [];
  const commands: {
    commandId: Id<'chatroom_machineCommandInbox'>;
    machineId: string;
    workingDir?: string;
  }[] = [];
  // A workspace-scoped command is important here: the daemon inbox uses its
  // working directory as the concurrency key, so separate workspaces can be
  // stopped in parallel without two rooms sharing a machine-wide barrier.
  for (const workspace of workspaces) {
    if (!ownedMachineIds.has(workspace.machineId)) continue;
    const commandId = await enqueueMachineCommand(ctx, {
      machineId: workspace.machineId,
      command: {
        type: 'agent.stop',
        chatroomId: args.chatroomId,
        workspaceId: workspace._id,
        workingDir: workspace.workingDir,
        ...(args.finalizeChatroom === undefined ? {} : { finalizeChatroom: args.finalizeChatroom }),
      },
    });
    commandIds.push(commandId);
    commands.push({ commandId, machineId: workspace.machineId, workingDir: workspace.workingDir });
  }
  // Preserve the legacy recovery path for agents recorded before workspace
  // registration was introduced.
  const workspaceMachineIds = new Set(workspaces.map((workspace) => workspace.machineId));
  for (const machineId of machineIds) {
    if (!ownedMachineIds.has(machineId)) continue;
    if (workspaceMachineIds.has(machineId)) continue;
    const commandId = await enqueueMachineCommand(ctx, {
      machineId,
      command: {
        type: 'agent.stop',
        chatroomId: args.chatroomId,
        ...(args.finalizeChatroom === undefined ? {} : { finalizeChatroom: args.finalizeChatroom }),
      },
    });
    commandIds.push(commandId);
    commands.push({ commandId, machineId });
  }
  return { commandIds, commands };
}

export async function requestWorkspaceAgentStop(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    machineId: string;
    role: string;
    workingDir?: string | undefined;
    /** Authenticated owner; the request is refused for a foreign/absent room. */
    actorUserId: Id<'users'>;
  }
): Promise<{ commandIds: Id<'chatroom_machineCommandInbox'>[] }> {
  // Same gate as bulk stop: the machine must be the room owner's current
  // registration. A foreign or absent target returns the existing empty
  // refusal with no queue write.
  const scope = await authorizeRoomOwnerMachine(ctx, {
    actorUserId: args.actorUserId,
    machineId: args.machineId,
    chatroomId: args.chatroomId,
  });
  if (!scope) return { commandIds: [] };

  const commandId = await enqueueMachineCommand(ctx, {
    machineId: args.machineId,
    command: {
      type: 'agent.stop',
      chatroomId: args.chatroomId,
      role: args.role,
      ...(args.workingDir ? { workingDir: args.workingDir } : {}),
    },
  });
  return { commandIds: [commandId] };
}
