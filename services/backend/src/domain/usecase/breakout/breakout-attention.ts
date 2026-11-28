/**
 * Review (attention) indicator for breakout rooms. This module is the only writer of
 * `chatroom_breakoutAttention` trigger and `seenAt` fields.
 *
 * "Needs the user" is derived in the entity (`needsUserAttention`): the latest trigger is later
 * than `seenAt`. Triggers never rewind, so a late duplicate cannot clear or lower the indicator.
 */
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

export type BreakoutAttentionTrigger = 'handoff_to_user' | 'backlog_review' | 'agent_error';

async function loadAttentionRow(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_breakoutAttention'> | null> {
  return await ctx.db
    .query('chatroom_breakoutAttention')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
}

/**
 * Raise one review trigger. No-op when the room has no attention row or the row is inactive
 * (retired), and monotonic: the stored timestamp is max(existing, now) so a late duplicate
 * can never rewind it.
 */
// fallow-ignore-next-line complexity
export async function touchBreakoutAttention(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    trigger: BreakoutAttentionTrigger;
    /** The role that failed; stored only for `agent_error`. */
    role?: string | undefined;
    now: number;
  }
): Promise<void> {
  const row = await loadAttentionRow(ctx, input.chatroomId);
  if (!row || row.isActive === false) return;

  switch (input.trigger) {
    case 'handoff_to_user':
      await ctx.db.patch('chatroom_breakoutAttention', row._id, {
        handoffToUserAt: Math.max(row.handoffToUserAt ?? 0, input.now),
      });
      return;
    case 'backlog_review':
      await ctx.db.patch('chatroom_breakoutAttention', row._id, {
        backlogReviewAt: Math.max(row.backlogReviewAt ?? 0, input.now),
      });
      return;
    case 'agent_error':
      await ctx.db.patch('chatroom_breakoutAttention', row._id, {
        agentErrorAt: Math.max(row.agentErrorAt ?? 0, input.now),
        ...(input.role ? { agentErrorRole: input.role } : {}),
      });
      return;
  }
}

/** Clears the indicator: everything triggered at or before `now` is considered seen. */
export async function markBreakoutAttentionSeen(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<void> {
  const row = await loadAttentionRow(ctx, input.chatroomId);
  if (!row) return;
  await ctx.db.patch('chatroom_breakoutAttention', row._id, { seenAt: input.now });
}
