/**
 * Human-readable workspace labels for starts and favourite offers.
 *
 * A slot id (workspace id + normalized role) is always independent of the
 * label. Labels combine the machine alias/hostname with the workspace
 * directory; when two active workspaces share an alias the directory keeps
 * them distinguishable.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../../convex/_generated/server';

type DbCtx = QueryCtx | MutationCtx;

// fallow-ignore-next-line complexity
function formatWorkspaceLabel(
  machine: Doc<'chatroom_machines'> | null | undefined,
  workspace: Doc<'chatroom_workspaces'>
): string {
  const machineLabel = machine?.alias ?? machine?.hostname ?? workspace.hostname;
  return `${machineLabel} (${workspace.workingDir})`;
}

export async function loadWorkspaceMachines(
  ctx: DbCtx,
  workspaces: readonly Doc<'chatroom_workspaces'>[]
): Promise<Map<string, Doc<'chatroom_machines'>>> {
  const machineIds = [...new Set(workspaces.map((workspace) => workspace.machineId))];
  const machines = new Map<string, Doc<'chatroom_machines'>>();
  for (const machineId of machineIds) {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    if (machine) machines.set(machineId, machine);
  }
  return machines;
}

export function buildWorkspaceLabelMap(
  workspaces: readonly Doc<'chatroom_workspaces'>[],
  machines: ReadonlyMap<string, Doc<'chatroom_machines'>>
): Map<Id<'chatroom_workspaces'>, string> {
  return new Map(
    workspaces.map((workspace) => [
      workspace._id,
      formatWorkspaceLabel(machines.get(workspace.machineId), workspace),
    ])
  );
}
