// fallow-ignore-file code-duplication
import { ConvexError } from 'convex/values';

import { listLastSentLaunchRequestsForChatroom } from './get-last-sent-launch-request';
import { isMachineOwnedByUser } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { isActiveWorkspace } from '../../entities/workspace';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';
import { listActiveWorkspaces } from '../workspace/list-active-workspaces';

/** Bounded switch preflight limits (see the design's reads/limits table). */
const TEAM_SWITCH_LIMITS = {
  workspaces: 128,
  statusRows: 512,
  snapshots: 512,
  participants: 256,
  commands: 512,
} as const;

const LIVE_ROLES = new Set(['starting', 'waiting', 'working']);

function limitExceeded(what: string): ConvexError<BackendError> {
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.AGENT_OPERATION_LIMIT,
    message: `Team switch preflight exceeded the ${what} limit; nothing was changed.`,
  });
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

async function takeBounded<T>(
  query: { take: (n: number) => Promise<T[]> },
  limit: number,
  what: string
): Promise<T[]> {
  const rows = await query.take(limit + 1);
  if (rows.length > limit) throw limitExceeded(what);
  return rows;
}

export interface TeamSwitchStopPlan {
  readonly room: Doc<'chatroom_rooms'>;
  readonly workspaces: Doc<'chatroom_workspaces'>[];
  readonly statusRows: Doc<'chatroom_agentRoleStatusReadModel'>[];
  readonly launchRequests: Doc<'chatroom_agentLastSentLaunchRequests'>[];
  readonly participants: Doc<'chatroom_participants'>[];
  /** Machines owned by this room's owner; only these receive a barrier. */
  readonly registeredMachineIds: string[];
  /** Discovered machines that are missing or owned by someone else. */
  readonly unavailableMachineIds: string[];
  readonly hadRunningOrStarting: boolean;
  readonly activeAgentCount: number;
}

/**
 * Reads every room-local source that can identify a process to stop: active
 * workspaces, all room launch snapshots (including prior teams), observed
 * status rows and participants. Bounds each read and throws the typed limit
 * error before any write. Reused by the switch transaction.
 */
// fallow-ignore-next-line complexity
export async function planChatroomTeamSwitchStop(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; previousTeamStructureId?: string | undefined }
): Promise<TeamSwitchStopPlan> {
  const room = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!room) throw new Error(`Chatroom ${args.chatroomId} not found`);

  const workspaceRows = await takeBounded(
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    TEAM_SWITCH_LIMITS.workspaces,
    'workspace'
  );
  const workspaces = workspaceRows.filter((workspace) => isActiveWorkspace(workspace.removedAt));

  const statusRows = await takeBounded(
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    TEAM_SWITCH_LIMITS.statusRows,
    'status row'
  );
  const allLaunchRequests = await takeBounded(
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    TEAM_SWITCH_LIMITS.snapshots,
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
  const participants = await takeBounded(
    ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId)),
    TEAM_SWITCH_LIMITS.participants,
    'participant'
  );

  const machineIds = new Set<string>();
  for (const workspace of workspaces) machineIds.add(workspace.machineId);
  addObservedMachineIds(machineIds, { launchRequests, statusRows, participants });

  const registeredMachineIds: string[] = [];
  const unavailableMachineIds: string[] = [];
  for (const machineId of machineIds) {
    if (await isMachineOwnedByUser(ctx, { machineId, ownerId: room.ownerId }))
      registeredMachineIds.push(machineId);
    else unavailableMachineIds.push(machineId);
  }

  // Activity is room-wide: a role outside the source team still holds a process
  // the switch must stop.
  let hadRunningOrStarting = false;
  const slots = new Set<string>();
  for (const row of statusRows) {
    const live = LIVE_ROLES.has(row.status);
    const pidOutsideStopping = row.observedPid !== undefined && row.status !== 'stopping';
    if (row.status === 'starting') hadRunningOrStarting = true;
    if (live) hadRunningOrStarting = true;
    if (pidOutsideStopping) hadRunningOrStarting = true;
    if (live || pidOutsideStopping) {
      slots.add(`${row.role}|${row.machineId ?? ''}|${row.workspaceId ?? row.workingDir ?? ''}`);
    }
  }
  for (const request of launchRequests) {
    slots.add(`${request.role}|${request.machineId}|${request.workspaceId ?? request.workingDir}`);
  }

  // Pending/processing start or restart commands that are still live also count
  // as "starting" for the confirmation decision.
  const now = Date.now();
  for (const machineId of machineIds) {
    for (const status of ['pending', 'processing'] as const) {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', status)
        )
        .take(TEAM_SWITCH_LIMITS.commands + 1);
      if (rows.length > TEAM_SWITCH_LIMITS.commands) throw limitExceeded('command');
      for (const row of rows) {
        if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart')
          continue;
        if (row.command.chatroomId !== args.chatroomId) continue;
        if (row.deadline <= now) continue;
        hadRunningOrStarting = true;
        slots.add(`${row.command.role}|${machineId}|${row.command.workingDir}`);
      }
    }
  }

  return {
    room,
    workspaces,
    statusRows,
    launchRequests,
    participants,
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
  let examined = 0;

  for (const machineId of plan.registeredMachineIds) {
    // Drop pre-switch pending starts/restarts; keep processing rows so the
    // daemon's serial tail drains them before the stop.
    for (const status of ['pending'] as const) {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', status)
        )
        .take(TEAM_SWITCH_LIMITS.commands + 1);
      examined += rows.length;
      if (examined > TEAM_SWITCH_LIMITS.commands) throw limitExceeded('command');
      for (const row of rows) {
        if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart')
          continue;
        if (row.command.chatroomId !== args.chatroomId) continue;
        await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      }
    }

    const existing = await findTeamSwitchStop(ctx, {
      chatroomId: args.chatroomId,
      machineId,
    });
    if (existing) {
      commandIds.push(existing._id);
      commands.push({ commandId: existing._id, machineId });
      continue;
    }
    const commandId = await enqueueMachineCommand(ctx, {
      machineId,
      teamSwitchChatroomId: args.chatroomId,
      command: { type: 'agent.stop', chatroomId: args.chatroomId },
    });
    commandIds.push(commandId);
    commands.push({ commandId, machineId });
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
  }
): Promise<{ commandIds: Id<'chatroom_machineCommandInbox'>[] }> {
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
