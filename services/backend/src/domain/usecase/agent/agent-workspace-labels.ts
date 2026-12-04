/**
 * Human-readable workspace labels for starts and favourite offers.
 *
 * A slot id (workspace id + normalized role) is always independent of the
 * label. The label is the machine alias/hostname; the directory is appended
 * only when two active workspaces resolve to the same machine label, so the
 * common single-workspace case stays short and only repeated aliases need the
 * disambiguating directory.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx, MutationCtx } from '../../../../convex/_generated/server';

type DbCtx = QueryCtx | MutationCtx;

function machineLabel(
  machine: Doc<'chatroom_machines'> | null | undefined,
  workspace: Doc<'chatroom_workspaces'>
): string {
  if (!machine) return workspace.hostname;
  if (machine.alias) return machine.alias;
  return machine.hostname;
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
  const entries = workspaces.map((workspace) => ({
    workspace,
    base: machineLabel(machines.get(workspace.machineId), workspace),
  }));
  const counts = new Map<string, number>();
  for (const { base } of entries) counts.set(base, (counts.get(base) ?? 0) + 1);
  return new Map(
    entries.map(({ workspace, base }) => [
      workspace._id,
      (counts.get(base) ?? 0) > 1 ? `${base} (${workspace.workingDir})` : base,
    ])
  );
}
