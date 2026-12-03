import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { getTeamStructure } from '../../entities/team-presets';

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

/**
 * The normalized roles of the active team. `user` is never a member: it is the
 * human participant, not a remotely managed agent slot.
 */
export async function getActiveTeamMemberRoles(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Set<string> | null> {
  const active = await getActiveTeamStructure(ctx, chatroomId);
  if (!active) return null;
  return new Set(
    getTeamStructure({ teamId: active.teamStructureId }).roles.map(({ role }) =>
      role.trim().toLowerCase()
    )
  );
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
