/**
 * Convex state updates when a daemon-spawned agent starts (no event-stream insert).
 */

import {
  findAgentRoleStatusRow,
  projectAgentRoleStatusReadModel,
  type ProjectRoleStatusResult,
} from './project-agent-role-status-read-model';
import type { LifecycleOutboxOrder } from './team-switch-observation';
import type { Id, Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { CurrentSpawnedFact } from '../../../../convex/validators/agent_lifecycle_fact';

/**
 * The resolved spawn observation handed to the state writer: the current fact
 * without its discriminant, plus the verified machine, the launch document
 * authorization selected and the durable causal position.
 */
export type ResolvedSpawnWrite = Omit<CurrentSpawnedFact, 'kind'> & {
  machineId: string;
  launchRequest: Doc<'chatroom_agentLastSentLaunchRequests'>;
  outboxOrder?: LifecycleOutboxOrder | undefined;
};

async function upsertRestartMetricForHour(
  ctx: MutationCtx,
  args: {
    machineId: string;
    role: string;
    chatroomId: Id<'chatroom_rooms'>;
    workingDir: string;
    model: string;
    agentType: string;
    hourBucket: number;
  }
): Promise<void> {
  const existingMetric = await ctx.db
    .query('chatroom_agentRestartMetrics')
    .withIndex('by_machine_role_hour', (q) =>
      q.eq('machineId', args.machineId).eq('role', args.role).eq('hourBucket', args.hourBucket)
    )
    .filter((q) =>
      q.and(
        q.eq(q.field('chatroomId'), args.chatroomId),
        q.eq(q.field('model'), args.model),
        q.eq(q.field('workingDir'), args.workingDir),
        q.eq(q.field('agentType'), args.agentType)
      )
    )
    .first();

  if (existingMetric) {
    await ctx.db.patch('chatroom_agentRestartMetrics', existingMetric._id, {
      count: existingMetric.count + 1,
    });
    return;
  }

  await ctx.db.insert('chatroom_agentRestartMetrics', {
    machineId: args.machineId,
    role: args.role,
    chatroomId: args.chatroomId,
    workingDir: args.workingDir,
    model: args.model,
    agentType: args.agentType,
    hourBucket: args.hourBucket,
    count: 1,
  });
}

// fallow-ignore-next-line complexity
export async function recordAgentSpawnedState(
  ctx: MutationCtx,
  args: ResolvedSpawnWrite
): Promise<ProjectRoleStatusResult> {
  const role = args.role.trim().toLowerCase();
  // The bound workspace is authoritative: never re-derive it from the room's
  // latest role snapshot. Null selects the exact unscoped row.
  const workspaceId = args.configuration.binding.workspaceId;

  // A replayed same-PID fact on this machine's exact row is already applied.
  // A same-number PID on another machine or workspace is never a duplicate.
  const existing = await findAgentRoleStatusRow(ctx, {
    chatroomId: args.chatroomId,
    workspaceId,
    role,
  });
  if (existing?.machineId === args.machineId && existing.observedPid === args.pid) {
    return { applied: true };
  }

  const now = Date.now();
  const result = await projectAgentRoleStatusReadModel(ctx, {
    chatroomId: args.chatroomId,
    workspaceId,
    role: args.role,
    launchRequest: args.launchRequest,
    event: { status: 'starting' },
    agentType: args.launchRequest.agentType,
    observedPid: args.pid,
    observedAt: args.emittedAt,
    sourceMachineId: args.machineId,
    sourceEventAt: args.emittedAt,
    sourceRevisionKey: args.revisionKey,
    sourceOutboxOrder: args.outboxOrder,
  });

  // Count only an applied projection. A stale or mismatched observation is
  // acknowledged as a skip and writes no metric.
  if (!result.applied) return result;

  await upsertRestartMetricForHour(ctx, {
    machineId: args.machineId,
    role,
    chatroomId: args.chatroomId,
    workingDir: args.launchRequest.workingDir,
    model: args.configuration.model ?? args.launchRequest.model,
    agentType: args.launchRequest.agentHarness as string,
    hourBucket: Math.floor(now / 3_600_000) * 3_600_000,
  });

  return result;
}
