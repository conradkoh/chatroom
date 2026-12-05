/**
 * Read side of breakout rooms: the parent's active list, the retired history, the activity-bar
 * attention count and the room context a breakout agent or the room header reads.
 *
 * Every row shape is derived here once, so the list, the context and the count cannot disagree
 * about whether a room needs the user or what its status is. The display precedence itself lives
 * in the entity (`deriveBreakoutDisplayStatus`); this module only gathers its inputs.
 *
 * Read budget (see `data-design`): the always-mounted count reads only `by_parent_active`
 * (≤ BREAKOUT_ACTIVE_CAP_PER_PARENT small rows). The list adds per-room reads but never reads
 * participant or liveness rows, so agent heartbeats do not invalidate it.
 */
import type { PaginationOptions, PaginationResult } from 'convex/server';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../../convex/_generated/server';
import {
  BREAKOUT_ACTIVE_CAP_PER_PARENT,
  BREAKOUT_SUPPORTED_HARNESSES,
  type BreakoutDisplayStatus,
  type BreakoutLifecycle,
  deriveBreakoutDisplayStatus,
  needsUserAttention,
} from '../../entities/breakout-room';
import { getTeamStructure } from '../../entities/team-presets';
import { getActiveTeamStructure } from '../team/active-team-structure';

type DbCtx = QueryCtx | MutationCtx;
type AttentionRow = Doc<'chatroom_breakoutAttention'>;
type RoomRow = Doc<'chatroom_breakoutRooms'>;

export type BreakoutAttentionReason = 'handoff_to_user' | 'backlog_review' | 'agent_error';
export type BreakoutProvisioningStep = NonNullable<RoomRow['provisioningStep']>;

const DEFAULT_ROOM_NAME = 'Breakout room';
const UNKNOWN_TEAM_NAME = 'Unknown';

export interface BreakoutMachineView {
  machineName: string;
  machineOnline: boolean;
}

/** One row of the parent's active breakout list (the webapp contract). */
export interface BreakoutRoomRow {
  chatroomId: Id<'chatroom_rooms'>;
  name: string;
  teamStructureId: string;
  teamName: string;
  machineId: string;
  machineName: string;
  machineOnline: boolean;
  lifecycle: BreakoutLifecycle;
  displayStatus: BreakoutDisplayStatus;
  provisioningStep?: BreakoutProvisioningStep;
  lifecycleError?: { code: string; message: string; occurredAt: number };
  needsUser: boolean;
  attentionReasons: BreakoutAttentionReason[];
  createdAt: number;
  lifecycleUpdatedAt: number;
}

export interface BreakoutRoomSummary {
  chatroomId: Id<'chatroom_rooms'>;
  name: string;
  teamName: string;
  machineName: string;
  retiredAt: number;
  retiredReason: 'user' | 'machine_deleted';
}

export interface BreakoutRoomContext {
  chatroomId: Id<'chatroom_rooms'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  parentName: string;
  machineId: string;
  machineName: string;
  lifecycle: BreakoutLifecycle;
  provisioningStep?: BreakoutProvisioningStep;
  lifecycleError?: { code: string; message: string; occurredAt: number };
  lifecycleUpdatedAt: number;
  displayStatus: BreakoutDisplayStatus;
  isReadOnly: boolean;
  canSend: boolean;
  cannotSendReason?: 'retired' | 'parent_archived' | 'machine_offline' | 'starting';
  supportedHarnesses: typeof BREAKOUT_SUPPORTED_HARNESSES;
}

/** Machine display name (alias, else hostname, else the id) and its liveness. */
// fallow-ignore-next-line complexity
export async function loadBreakoutMachineView(
  ctx: DbCtx,
  machineId: string
): Promise<BreakoutMachineView> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  const status = await ctx.db
    .query('chatroom_machineStatus')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return {
    machineName: machine?.alias ?? machine?.hostname ?? machineId,
    machineOnline: status?.status === 'online',
  };
}

/** True when chatroom_machineStatus says online. Used by the user-send gate. */
export async function isBreakoutMachineOnline(ctx: DbCtx, machineId: string): Promise<boolean> {
  const status = await ctx.db
    .query('chatroom_machineStatus')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return status?.status === 'online';
}

/** Reasons whose timestamp is later than the last time the user looked. Order is fixed. */
const ATTENTION_REASON_FIELDS = [
  ['handoff_to_user', 'handoffToUserAt'],
  ['backlog_review', 'backlogReviewAt'],
  ['agent_error', 'agentErrorAt'],
] as const;

/** Reasons whose timestamp is later than the last time the user looked. Order is fixed. */
function attentionReasons(attention: AttentionRow | null): BreakoutAttentionReason[] {
  if (!attention) return [];
  const seenAt = attention.seenAt ?? 0;
  return ATTENTION_REASON_FIELDS.filter(([, field]) => (attention[field] ?? -1) > seenAt).map(
    ([reason]) => reason
  );
}

async function loadAttention(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<AttentionRow | null> {
  return await ctx.db
    .query('chatroom_breakoutAttention')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
}

/** True when the room has at least one `in_progress` task. `.first()` is enough for the probe. */
async function hasInProgressTask(ctx: DbCtx, chatroomId: Id<'chatroom_rooms'>): Promise<boolean> {
  const task = await ctx.db
    .query('chatroom_tasks')
    .withIndex('by_chatroom_status', (q) =>
      q.eq('chatroomId', chatroomId).eq('status', 'in_progress')
    )
    .first();
  return task !== null;
}

function teamNameFor(teamStructureId: string | undefined): string {
  return teamStructureId
    ? getTeamStructure({ teamId: teamStructureId }).teamName
    : UNKNOWN_TEAM_NAME;
}

/** The room's lifecycle row, or null for a chatroom that is not a provisioned breakout room. */
async function loadRoomRow(ctx: DbCtx, chatroomId: Id<'chatroom_rooms'>): Promise<RoomRow | null> {
  return await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
}

/** Whether the room needs the user: an attention trigger newer than `seenAt`, never once retired. */
function roomNeedsUser(lifecycle: BreakoutLifecycle, attention: AttentionRow | null): boolean {
  return lifecycle !== 'retired' && attention !== null && needsUserAttention(attention);
}

// fallow-ignore-next-line complexity
export async function listBreakoutRoomRows(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<BreakoutRoomRow[]> {
  const rows = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_parent_active', (q) =>
      q.eq('parentChatroomId', parentChatroomId).eq('isActive', true)
    )
    .take(BREAKOUT_ACTIVE_CAP_PER_PARENT);

  const machineViews = new Map<string, BreakoutMachineView>();
  const list: BreakoutRoomRow[] = [];
  for (const row of rows) {
    const [room, activeTeam, attention, inProgress] = await Promise.all([
      ctx.db.get('chatroom_rooms', row.chatroomId),
      getActiveTeamStructure(ctx, row.chatroomId),
      loadAttention(ctx, row.chatroomId),
      hasInProgressTask(ctx, row.chatroomId),
    ]);
    let machine = machineViews.get(row.machineId);
    if (!machine) {
      machine = await loadBreakoutMachineView(ctx, row.machineId);
      machineViews.set(row.machineId, machine);
    }
    const needsUser = roomNeedsUser(row.lifecycle, attention);
    const teamStructureId = activeTeam?.teamStructureId;
    list.push({
      chatroomId: row.chatroomId,
      name: room?.name ?? DEFAULT_ROOM_NAME,
      teamStructureId: teamStructureId ?? '',
      teamName: teamNameFor(teamStructureId),
      machineId: row.machineId,
      machineName: machine.machineName,
      machineOnline: machine.machineOnline,
      lifecycle: row.lifecycle,
      displayStatus: deriveBreakoutDisplayStatus({
        lifecycle: row.lifecycle,
        machineOnline: machine.machineOnline,
        needsUser,
        hasInProgressTask: inProgress,
      }),
      ...(row.provisioningStep ? { provisioningStep: row.provisioningStep } : {}),
      ...(row.lifecycleError ? { lifecycleError: row.lifecycleError } : {}),
      needsUser,
      attentionReasons: attentionReasons(attention),
      createdAt: row.createdAt,
      lifecycleUpdatedAt: row.lifecycleUpdatedAt,
    });
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listRetiredBreakoutRoomRows(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'>,
  paginationOpts: PaginationOptions
): Promise<PaginationResult<BreakoutRoomSummary>> {
  const result = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_parent_active', (q) =>
      q.eq('parentChatroomId', parentChatroomId).eq('isActive', false)
    )
    .order('desc')
    .paginate(paginationOpts);
  const page = await Promise.all(result.page.map((row) => summarizeRetiredRoom(ctx, row)));
  return { ...result, page };
}

// fallow-ignore-next-line complexity
async function summarizeRetiredRoom(ctx: DbCtx, row: RoomRow): Promise<BreakoutRoomSummary> {
  const [room, activeTeam, machine] = await Promise.all([
    ctx.db.get('chatroom_rooms', row.chatroomId),
    getActiveTeamStructure(ctx, row.chatroomId),
    loadBreakoutMachineView(ctx, row.machineId),
  ]);
  return {
    chatroomId: row.chatroomId,
    name: room?.name ?? DEFAULT_ROOM_NAME,
    teamName: teamNameFor(activeTeam?.teamStructureId),
    machineName: machine.machineName,
    retiredAt: row.retiredAt ?? row.lifecycleUpdatedAt,
    retiredReason: row.retiredReason ?? 'user',
  };
}

/** Rooms in the parent's active list that need the user. Reads only `by_parent_active`. */
export async function countBreakoutAttention(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<number> {
  const rows = await ctx.db
    .query('chatroom_breakoutAttention')
    .withIndex('by_parent_active', (q) =>
      q.eq('parentChatroomId', parentChatroomId).eq('isActive', true)
    )
    .take(BREAKOUT_ACTIVE_CAP_PER_PARENT);
  return rows.filter((row) => needsUserAttention(row)).length;
}

/**
 * The room context for a breakout chatroom, or null for a main room (or a chatroom with no
 * lifecycle row). `cannotSendReason` precedence: retired, then parent archived, then machine offline.
 */
// fallow-ignore-next-line complexity
export async function loadBreakoutRoomContext(
  ctx: DbCtx,
  chatroom: Doc<'chatroom_rooms'>
): Promise<BreakoutRoomContext | null> {
  if (chatroom.breakoutParentId === undefined) return null;
  const row = await loadRoomRow(ctx, chatroom._id);
  if (!row) return null;

  const [parent, attention, inProgress, machine] = await Promise.all([
    ctx.db.get('chatroom_rooms', chatroom.breakoutParentId),
    loadAttention(ctx, chatroom._id),
    hasInProgressTask(ctx, chatroom._id),
    loadBreakoutMachineView(ctx, row.machineId),
  ]);

  const needsUser = roomNeedsUser(row.lifecycle, attention);
  const cannotSendReason = cannotSendReasonFor({
    lifecycle: row.lifecycle,
    parentActive: parent?.status === 'active',
    machineOnline: machine.machineOnline,
  });

  return {
    chatroomId: chatroom._id,
    parentChatroomId: chatroom.breakoutParentId,
    parentName: parent?.name ?? 'Untitled chatroom',
    machineId: row.machineId,
    machineName: machine.machineName,
    lifecycle: row.lifecycle,
    ...(row.provisioningStep ? { provisioningStep: row.provisioningStep } : {}),
    ...(row.lifecycleError ? { lifecycleError: row.lifecycleError } : {}),
    lifecycleUpdatedAt: row.lifecycleUpdatedAt,
    displayStatus: deriveBreakoutDisplayStatus({
      lifecycle: row.lifecycle,
      machineOnline: machine.machineOnline,
      needsUser,
      hasInProgressTask: inProgress,
    }),
    isReadOnly: row.lifecycle === 'retired',
    canSend: cannotSendReason === undefined,
    ...(cannotSendReason ? { cannotSendReason } : {}),
    supportedHarnesses: BREAKOUT_SUPPORTED_HARNESSES,
  };
}

/** Why a user cannot send, in precedence order: retired, parent archived, machine offline. */
// fallow-ignore-next-line complexity
function cannotSendReasonFor(input: {
  lifecycle: BreakoutLifecycle;
  parentActive: boolean;
  machineOnline: boolean;
}): BreakoutRoomContext['cannotSendReason'] {
  if (input.lifecycle === 'retired') return 'retired';
  if (!input.parentActive) return 'parent_archived';
  if (!input.machineOnline) return 'machine_offline';
  return undefined;
}
