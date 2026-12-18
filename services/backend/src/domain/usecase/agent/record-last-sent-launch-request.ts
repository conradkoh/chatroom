import { recordRolePlacement } from './record-role-placement';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { AgentHarness, AgentType } from '../../entities/agent';

export interface LastSentLaunchRequestInput {
  requestId: string;
  commandId: string;
  chatroomId: Id<'chatroom_rooms'>;
  teamStructureId: string;
  role: string;
  agentType: AgentType;
  machineId: string;
  workspaceId?: Id<'chatroom_workspaces'> | undefined;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  reason: string;
  wantResume: boolean;
  requestedBy: Id<'users'>;
  requestedAt: number;
}

/**
 * Records the latest complete launch request sent by the webapp for a role and
 * dual-writes the role placement that routing readers consume first.
 *
 * This is a request snapshot, not a desired-state record: the daemon remains
 * authoritative for whether the request was accepted or what is running.
 */
export async function recordLastSentLaunchRequest(
  ctx: MutationCtx,
  input: LastSentLaunchRequestInput
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'>> {
  return upsertLastSentLaunchRequest(ctx, input);
}

export interface UpsertLastSentLaunchRequestOptions {
  /**
   * Keep an existing snapshot untouched. A saved-config start reuses the saved
   * request and writes the row only when it is missing, so the snapshot's
   * original request metadata stays intact.
   */
  readonly preserveExisting?: boolean | undefined;
}

/**
 * Inserts or updates the launch-request snapshot for the role's request key and
 * dual-writes the role placement. The placement writer owns the config inbox
 * publish (`ensureWorkspaceAgentConfigInboxEvent`), so this dual-write cannot
 * publish two config events.
 */
export async function upsertLastSentLaunchRequest(
  ctx: MutationCtx,
  input: LastSentLaunchRequestInput,
  options: UpsertLastSentLaunchRequestOptions = {}
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'>> {
  const existing = await ctx.db
    .query('chatroom_agentLastSentLaunchRequests')
    .withIndex('by_requestKey', (q) => q.eq('requestKey', launchRequestKey(input)))
    .first();

  const saved =
    existing && options.preserveExisting
      ? existing
      : await upsertAndReadLaunchRequest(ctx, existing, input);

  await recordRolePlacementForLaunchRequest(ctx, input);
  return saved;
}

async function upsertAndReadLaunchRequest(
  ctx: MutationCtx,
  existing: Doc<'chatroom_agentLastSentLaunchRequests'> | null,
  input: LastSentLaunchRequestInput
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'>> {
  const id = await upsertLaunchRequestRow(ctx, existing, launchRequestFields(input));
  const updated = await ctx.db.get('chatroom_agentLastSentLaunchRequests', id);
  if (!updated) throw new Error('Failed to persist last-sent launch request');
  return updated;
}

async function recordRolePlacementForLaunchRequest(
  ctx: MutationCtx,
  input: LastSentLaunchRequestInput
): Promise<void> {
  // Only a remote snapshot routes to a machine. A custom snapshot stays
  // non-routable, matching the legacy reader rule in `getRolePlacementOrLegacy`.
  if (input.agentType !== 'remote') return;
  await recordRolePlacement(ctx, {
    chatroomId: input.chatroomId,
    role: input.role,
    machineId: input.machineId,
    workspaceId: input.workspaceId,
    agentHarness: input.agentHarness,
    model: input.model,
    workingDir: input.workingDir,
    now: input.requestedAt,
  });
}

/** Writes the snapshot row: inserts when absent, patches the existing row otherwise. */
async function upsertLaunchRequestRow(
  ctx: MutationCtx,
  existing: Doc<'chatroom_agentLastSentLaunchRequests'> | null,
  fields: ReturnType<typeof launchRequestFields>
): Promise<Id<'chatroom_agentLastSentLaunchRequests'>> {
  if (!existing) return ctx.db.insert('chatroom_agentLastSentLaunchRequests', fields);
  await ctx.db.patch('chatroom_agentLastSentLaunchRequests', existing._id, fields);
  return existing._id;
}

function launchRequestKey(input: LastSentLaunchRequestInput): string {
  // Workspace-scoped snapshots are independently reusable for the same role.
  // Keep the legacy key for non-workspace callers until those callers migrate.
  const role = input.role.trim().toLowerCase();
  return input.workspaceId
    ? `${input.chatroomId}:${input.teamStructureId}:${input.workspaceId}:${role}`
    : `${input.chatroomId}:${input.teamStructureId}:${role}`;
}

function launchRequestFields(input: LastSentLaunchRequestInput) {
  return {
    requestKey: launchRequestKey(input),
    requestId: input.requestId,
    commandId: input.commandId,
    chatroomId: input.chatroomId,
    teamStructureId: input.teamStructureId,
    role: input.role,
    agentType: input.agentType,
    machineId: input.machineId,
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    agentHarness: input.agentHarness,
    model: input.model,
    workingDir: input.workingDir,
    reason: input.reason,
    wantResume: input.wantResume,
    requestedBy: input.requestedBy,
    requestedAt: input.requestedAt,
  };
}
