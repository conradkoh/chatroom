import { computeNextRunAtForEnable, toScheduledPromptSchedule } from './compute-next-run-at';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../../convex/_generated/server';

export type LifecycleAction = 'archive';

export type LifecycleImpactKind = 'scheduled_prompt';

export type LifecycleImpact = { kind: LifecycleImpactKind; count: number };

export async function getChatroomLifecycleImpacts(
  ctx: QueryCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; action: LifecycleAction }
): Promise<LifecycleImpact[]> {
  if (args.action === 'archive') {
    const prompts = await ctx.db
      .query('chatroom_scheduledPrompts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect();
    const count = prompts.filter((p) => p.disabledReason === undefined).length;
    if (count === 0) return [];
    return [{ kind: 'scheduled_prompt', count }];
  }
  return [];
}

/**
 * Undo the prompt side of `archive`: restore each prompt with `disabledReason: 'archive'`.
 * A recurring prompt resumes from the restore time. A future once prompt keeps its `runAt`.
 * A past once prompt becomes user-disabled so the user can edit it and enable it again.
 * Its branches are the skip rule, the past-once rule, and the interval anchor.
 * The mark-as-current specs in chatrooms.archive.spec.ts cover each branch.
 */
// fallow-ignore-next-line complexity
export async function restoreScheduledPromptsFromArchive(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  now: number
): Promise<void> {
  const prompts = await ctx.db
    .query('chatroom_scheduledPrompts')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  for (const prompt of prompts) {
    if (prompt.disabledReason !== 'archive') continue;
    const schedule = toScheduledPromptSchedule(prompt);
    if (schedule.scheduleKind === 'once' && schedule.runAt <= now) {
      await ctx.db.patch('chatroom_scheduledPrompts', prompt._id, {
        disabledReason: 'user',
        isRunnable: false,
        nextRunAt: undefined,
        updatedAt: now,
      });
    } else {
      const anchor = schedule.scheduleKind === 'interval' ? prompt.lastRunAt : undefined;
      await ctx.db.patch('chatroom_scheduledPrompts', prompt._id, {
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: computeNextRunAtForEnable(schedule, now, anchor),
        updatedAt: now,
      });
    }
  }
}

export async function disableScheduledPromptsForArchive(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  now: number
): Promise<number> {
  const prompts = await ctx.db
    .query('chatroom_scheduledPrompts')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  let disabled = 0;
  for (const prompt of prompts) {
    if (prompt.disabledReason !== undefined) continue;
    await ctx.db.patch('chatroom_scheduledPrompts', prompt._id, {
      disabledReason: 'archive',
      isRunnable: false,
      nextRunAt: undefined,
      updatedAt: now,
    });
    disabled++;
  }
  return disabled;
}
