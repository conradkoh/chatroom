// fallow-ignore-file code-duplication
import { authorizeAgentStart } from './authorize-agent-start';
import type { AuthorizeAgentStartReason } from './authorize-agent-start';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import { recordAgentSpawnedState } from './record-agent-spawned-state';
import type { LifecycleOutboxOrder } from './team-switch-observation';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

export type RegisterSpawnedAgentArgs = {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  pid: number;
  model?: string | undefined;
  harnessSessionId?: string | undefined;
  reason?: string | undefined;
  emittedAt?: number | undefined;
  revisionKey?: string | undefined;
  outboxOrder?: LifecycleOutboxOrder | undefined;
};
export type RegisterSpawnedAgentResult =
  { accepted: true } | { accepted: false; reason: AuthorizeAgentStartReason };

// fallow-ignore-next-line complexity
export async function registerSpawnedAgentIfAuthorized(
  ctx: MutationCtx,
  args: RegisterSpawnedAgentArgs
): Promise<RegisterSpawnedAgentResult> {
  const auth = await authorizeAgentStart(ctx, args);
  if (!auth.allowed) return { accepted: false, reason: auth.reason };
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
  });
  if (!launchRequest || launchRequest.machineId !== args.machineId)
    return { accepted: false, reason: 'not_configured' };
  const normalizedRole = args.role.trim().toLowerCase();
  const existingStatus = launchRequest.workspaceId
    ? await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_workspace_role', (q) =>
          q
            .eq('chatroomId', args.chatroomId)
            .eq('workspaceId', launchRequest.workspaceId)
            .eq('role', normalizedRole)
        )
        .first()
    : await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('role', normalizedRole)
        )
        .first();
  if (existingStatus?.observedPid === args.pid) return { accepted: true };
  await recordAgentSpawnedState(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
    machineId: args.machineId,
    pid: args.pid,
    model: args.model,
    harnessSessionId: args.harnessSessionId,
    reason: args.reason,
    emittedAt: args.emittedAt,
    revisionKey: args.revisionKey,
    ...(args.outboxOrder === undefined ? {} : { outboxOrder: args.outboxOrder }),
  });
  return { accepted: true };
}
