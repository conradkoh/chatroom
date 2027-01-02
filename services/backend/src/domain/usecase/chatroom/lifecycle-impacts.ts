import { computeNextRunAtForEnable, toScheduledPromptSchedule } from './compute-next-run-at';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../../convex/_generated/server';

export type LifecycleAction = 'complete';

export type LifecycleImpactKind = 'scheduled_prompt';

export type LifecycleImpact = { kind: LifecycleImpactKind; count: number };

export async function getChatroomLifecycleImpacts(
  ctx: QueryCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; action: LifecycleAction }
): Promise<LifecycleImpact[]> {
  if (args.action === 'complete') {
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

/** Row fields the restore path writes. Derived from the prompt row schema. */
type ScheduledPromptRestorePatch = Pick<
  Doc<'chatroom_scheduledPrompts'>,
  'isRunnable' | 'updatedAt'
> & {
  disabledReason: Doc<'chatroom_scheduledPrompts'>['disabledReason'] | undefined;
  nextRunAt: Doc<'chatroom_scheduledPrompts'>['nextRunAt'] | undefined;
};

/**
 * Decide the restore patch for one prompt. Return `undefined` to keep the row unchanged.
 * Only a prompt with `disabledReason: 'archive'` is restored. A recurring prompt resumes
 * from the restore time and keeps its interval cadence. A future once prompt keeps its
 * `runAt`. A once prompt due at or before now becomes user-disabled, so the user can edit
 * it and enable it again. The mark-as-current specs in chatrooms.complete.spec.ts cover
 * each branch.
 */
function completionRestorePatch(
  prompt: Doc<'chatroom_scheduledPrompts'>,
  now: number
): ScheduledPromptRestorePatch | undefined {
  // Stored `disabledReason` value for a completed chatroom; rename needs a migration.
  if (prompt.disabledReason !== 'archive') return undefined;
  const schedule = toScheduledPromptSchedule(prompt);
  if (schedule.scheduleKind === 'once' && schedule.runAt <= now) {
    return { disabledReason: 'user', isRunnable: false, nextRunAt: undefined, updatedAt: now };
  }
  // Only an interval schedule reads the anchor. Daily and once ignore it.
  return {
    disabledReason: undefined,
    isRunnable: true,
    nextRunAt: computeNextRunAtForEnable(schedule, now, prompt.lastRunAt),
    updatedAt: now,
  };
}

/** Undo the prompt side of `complete` for one chatroom. See `completionRestorePatch`. */
export async function restoreScheduledPromptsFromCompletion(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  now: number
): Promise<void> {
  const prompts = await ctx.db
    .query('chatroom_scheduledPrompts')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  for (const prompt of prompts) {
    const patch = completionRestorePatch(prompt, now);
    if (patch === undefined) continue;
    await ctx.db.patch('chatroom_scheduledPrompts', prompt._id, patch);
  }
}

export async function disableScheduledPromptsForCompletion(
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
      // Stored `disabledReason` value for a completed chatroom; rename needs a migration.
      disabledReason: 'archive',
      isRunnable: false,
      nextRunAt: undefined,
      updatedAt: now,
    });
    disabled++;
  }
  return disabled;
}
