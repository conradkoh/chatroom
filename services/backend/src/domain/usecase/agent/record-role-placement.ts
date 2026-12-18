/**
 * Single writer for the role routing placement.
 *
 * `chatroom_agentRolePlacements` holds at most one row per (chatroomId, role).
 * A write that changes no routing field is suppressed so an unchanged start
 * neither rewrites the row nor invalidates the machine feed. The config inbox
 * publish lives here so every launch-request writer publishes at most one
 * event and only when the effective config differs.
 */

import { ensureWorkspaceAgentConfigInboxEvent } from './write-workspace-agent-config-inbox-event';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { omitUndefined } from '../../../../convex/lib/omitUndefined';
import type { AgentHarness } from '../../entities/agent';

export interface RolePlacementInput {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  workspaceId?: Id<'chatroom_workspaces'> | undefined;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  now?: number | undefined;
}

type RolePlacementFields = {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  workspaceId?: Id<'chatroom_workspaces'> | undefined;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  updatedAt: number;
};

const ROUTING_FIELDS = ['machineId', 'workspaceId', 'agentHarness', 'model', 'workingDir'] as const;

/**
 * Upserts the routing placement for one (chatroom, role).
 *
 * Returns the existing row without writing when every routing field matches.
 * Otherwise writes the row and ensures the daemon's config inbox has the
 * effective configuration.
 */
export async function recordRolePlacement(
  ctx: MutationCtx,
  input: RolePlacementInput
): Promise<Doc<'chatroom_agentRolePlacements'>> {
  const role = input.role.trim().toLowerCase();
  const existing = await findPlacement(ctx, input.chatroomId, role);
  const fields = rolePlacementFields(role, input);

  if (existing && samePlacement(existing, fields)) return existing;

  const id = await writePlacement(ctx, existing, fields);

  await ensureWorkspaceAgentConfigInboxEvent(ctx, {
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    role,
    agentHarness: input.agentHarness,
    model: input.model,
    workingDir: input.workingDir,
  });

  return await readSavedPlacement(ctx, id);
}

async function findPlacement(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  role: string
): Promise<Doc<'chatroom_agentRolePlacements'> | null> {
  return await ctx.db
    .query('chatroom_agentRolePlacements')
    .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
    .first();
}

function rolePlacementFields(role: string, input: RolePlacementInput): RolePlacementFields {
  return {
    chatroomId: input.chatroomId,
    role,
    machineId: input.machineId,
    workspaceId: input.workspaceId,
    agentHarness: input.agentHarness,
    model: input.model,
    workingDir: input.workingDir,
    updatedAt: input.now ?? Date.now(),
  };
}

/** Compares every routing field; `updatedAt` never counts as a change. */
function samePlacement(
  existing: Doc<'chatroom_agentRolePlacements'>,
  fields: RolePlacementFields
): boolean {
  return ROUTING_FIELDS.every((field) => existing[field] === fields[field]);
}

async function writePlacement(
  ctx: MutationCtx,
  existing: Doc<'chatroom_agentRolePlacements'> | null,
  fields: RolePlacementFields
): Promise<Id<'chatroom_agentRolePlacements'>> {
  if (!existing) {
    return await ctx.db.insert('chatroom_agentRolePlacements', omitUndefined(fields));
  }
  // An explicit undefined clears `workspaceId` when the placement leaves a workspace.
  await ctx.db.patch('chatroom_agentRolePlacements', existing._id, fields);
  return existing._id;
}

async function readSavedPlacement(
  ctx: MutationCtx,
  id: Id<'chatroom_agentRolePlacements'>
): Promise<Doc<'chatroom_agentRolePlacements'>> {
  const saved = await ctx.db.get('chatroom_agentRolePlacements', id);
  if (!saved) throw new Error('Failed to persist role placement');
  return saved;
}
