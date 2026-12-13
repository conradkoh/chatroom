import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  DEFAULT_TEAM_PRESET_ID,
  getTeamPreset,
  getTeamStructure,
  type TeamStructure,
} from '../../entities/team-presets';

type DbCtx = MutationCtx | QueryCtx;
export type ActiveTeamStructure = Doc<'chatroom_activeTeamStructures'>;

/** The optimistic token the UI echoes back when confirming a switch. */
export interface AssignmentToken {
  teamStructureId: string;
  updatedAt: number;
}

/** Projects a row to its assignment token, or `null` when the room is unassigned. */
export function toAssignmentToken(row: ActiveTeamStructure | null): AssignmentToken | null {
  return row ? { teamStructureId: row.teamStructureId, updatedAt: row.updatedAt } : null;
}

export async function getActiveTeamStructure(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<ActiveTeamStructure | null> {
  return (
    (await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()) ?? null
  );
}

/** The active assignment together with the team structure it resolves to. */
export interface ResolvedActiveTeam {
  active: ActiveTeamStructure;
  structure: TeamStructure;
}

/**
 * Resolves the active team once, with the room's persisted roles as the
 * compatibility fallback for imported/custom structures. Preset ids ignore the
 * persisted roles, so preset behaviour is unchanged.
 *
 * Callers that need both the assignment token and the role list must use this
 * helper instead of resolving the bare team twice.
 */
export async function resolveActiveTeam(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<ResolvedActiveTeam | null> {
  const active = await getActiveTeamStructure(ctx, chatroomId);
  if (!active) return null;
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  return { active, structure: resolveStructure(active, room) };
}

function resolveStructure(
  active: ActiveTeamStructure,
  room: Doc<'chatroom_rooms'> | null
): TeamStructure {
  if (!room) return getTeamStructure({ teamId: active.teamStructureId });
  return getTeamStructure({
    teamId: active.teamStructureId,
    persistedRoles: room.teamRoles ? room.teamRoles : null,
    persistedEntryPoint: room.teamEntryPoint ? room.teamEntryPoint : null,
  });
}

/**
 * The normalized roles of the active team. `user` is never a member: it is the
 * human participant, not a remotely managed agent slot.
 *
 * A custom/imported structure without persisted role metadata must not look
 * like an empty team: `null` keeps the pre-assignment compatibility behaviour
 * (every role allowed) instead of dropping its lifecycle observations.
 */
export async function getActiveTeamMemberRoles(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Set<string> | null> {
  const resolved = await resolveActiveTeam(ctx, chatroomId);
  if (!resolved) return null;
  const roles = resolved.structure.roles.filter(({ role }) => role.trim().toLowerCase() !== 'user');
  if (roles.length === 0) return null;
  return new Set(roles.map(({ role }) => role.trim().toLowerCase()));
}

/**
 * True when `role` may be projected while an active assignment exists. Rooms
 * with no assignment keep the pre-assignment compatibility behaviour (all roles
 * allowed). `user` is excluded only from remote-agent lifecycle decisions.
 */
export async function isActiveTeamMemberRole(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>,
  role: string
): Promise<boolean> {
  const members = await getActiveTeamMemberRoles(ctx, chatroomId);
  if (!members) return true;
  return members.has(role.trim().toLowerCase());
}

/**
 * The team a derived room inherits from its parent. The persisted fields are the
 * parent's deprecated role fields, carried only for a non-preset parent.
 */
export interface InheritedTeamAssignment {
  teamStructureId: string;
  persistedRoles: readonly string[] | undefined;
  persistedEntryPoint: string | undefined;
}

/** The default preset, as `chatrooms.create` applies it to an absent team. */
function defaultInheritedTeam(): InheritedTeamAssignment {
  return {
    teamStructureId: getTeamStructure({ teamId: DEFAULT_TEAM_PRESET_ID }).teamStructureId,
    persistedRoles: undefined,
    persistedEntryPoint: undefined,
  };
}

/** The normalized structure id of a parent's active team, else the default preset. */
async function parentTeamStructureId(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<string> {
  const active = await getActiveTeamStructure(ctx, parentChatroomId);
  const teamId = active === null ? DEFAULT_TEAM_PRESET_ID : active.teamStructureId;
  return getTeamStructure({ teamId }).teamStructureId;
}

/**
 * Resolves the team a child room starts with. The parent's active assignment
 * wins; an absent parent or assignment yields the default preset, as
 * `chatrooms.create` does. A non-preset structure carries its roles only in the
 * deprecated room fields, so the parent's fields come along for such a parent.
 * A preset resolves its own roles, so the child leaves those fields absent.
 * Reads only: the caller writes the row with `upsertActiveTeamStructure`.
 */
export async function resolveInheritedTeamAssignment(
  ctx: DbCtx,
  parentChatroomId: Id<'chatroom_rooms'> | null
): Promise<InheritedTeamAssignment> {
  if (parentChatroomId === null) return defaultInheritedTeam();
  const parent = await ctx.db.get('chatroom_rooms', parentChatroomId);
  if (parent === null) return defaultInheritedTeam();
  const teamStructureId = await parentTeamStructureId(ctx, parent._id);
  if (getTeamPreset(teamStructureId) !== undefined) {
    return { teamStructureId, persistedRoles: undefined, persistedEntryPoint: undefined };
  }
  return {
    teamStructureId,
    persistedRoles: parent.teamRoles,
    persistedEntryPoint: parent.teamEntryPoint,
  };
}

/**
 * The deprecated room fields a child copies from its parent. Absent fields stay
 * absent, so a preset child row stays identical to today's rows.
 */
export function inheritedTeamRoomFields(inherited: InheritedTeamAssignment): {
  teamRoles?: string[];
  teamEntryPoint?: string;
} {
  return {
    ...(inherited.persistedRoles === undefined ? {} : { teamRoles: [...inherited.persistedRoles] }),
    ...(inherited.persistedEntryPoint === undefined
      ? {}
      : { teamEntryPoint: inherited.persistedEntryPoint }),
  };
}

export async function upsertActiveTeamStructure(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    teamStructureId: string;
    updatedBy: Id<'users'>;
    now?: number;
    /** Explicit monotonic token time. Defaults to `now`. */
    updatedAt?: number;
    /** Replaces the per-machine watermark list when provided. */
    teamStopWatermarks?: ActiveTeamStructure['teamStopWatermarks'];
  }
): Promise<ActiveTeamStructure> {
  const now = input.now ?? Date.now();
  const updatedAt = input.updatedAt ?? now;
  const existing = await getActiveTeamStructure(ctx, input.chatroomId);
  if (existing) {
    await ctx.db.patch('chatroom_activeTeamStructures', existing._id, {
      teamStructureId: input.teamStructureId,
      updatedBy: input.updatedBy,
      updatedAt,
      ...(input.teamStopWatermarks === undefined
        ? {}
        : { teamStopWatermarks: input.teamStopWatermarks }),
    });
    const updated = await ctx.db.get('chatroom_activeTeamStructures', existing._id);
    if (!updated) throw new Error('Failed to update active team structure');
    return updated;
  }

  const id = await ctx.db.insert('chatroom_activeTeamStructures', {
    chatroomId: input.chatroomId,
    teamStructureId: input.teamStructureId,
    updatedBy: input.updatedBy,
    createdAt: now,
    updatedAt,
    ...(input.teamStopWatermarks === undefined
      ? {}
      : { teamStopWatermarks: input.teamStopWatermarks }),
  });
  const created = await ctx.db.get('chatroom_activeTeamStructures', id);
  if (!created) throw new Error('Failed to create active team structure');
  return created;
}
