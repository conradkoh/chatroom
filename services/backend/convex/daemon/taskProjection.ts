import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { taskProjectionFactValidator } from '../../src/domain/entities/task-projection';
import { applyTaskProjection } from '../../src/domain/usecase/task/apply-task-projection';
import { mutation } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

/**
 * Applies one batch of daemon task projection facts.
 *
 * The authorized machine is the only scope the facts may name. Each fact is
 * applied monotonically by the task's `updatedAt` revision; the returned
 * results tell the daemon whether a fact is accounted for, duplicated, stale,
 * rejected, or belongs to a missing task.
 */
export const apply = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    facts: v.array(taskProjectionFactValidator),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const results = [];
    for (const fact of args.facts) {
      results.push(await applyTaskProjection(ctx, args.machineId, fact));
    }
    return { results };
  },
});
