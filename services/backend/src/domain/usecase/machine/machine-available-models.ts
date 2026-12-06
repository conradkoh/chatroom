/**
 * Machine available models — the single owner of both catalogue tables.
 *
 * Per-harness rows keep single-harness readers from loading the large catalogue.
 * The old whole-machine row remains a transition fallback until migration runs.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { LOCAL_DISCOVERY_ONLY_HARNESSES } from '../../entities/harness/model-catalog';

const LOCAL_DISCOVERY_ONLY: ReadonlySet<string> = new Set(LOCAL_DISCOVERY_ONLY_HARNESSES);

type HarnessRow = Doc<'chatroom_machineHarnessModels'>;

function listHarnessRows(ctx: QueryCtx | MutationCtx, machineId: string): Promise<HarnessRow[]> {
  return ctx.db
    .query('chatroom_machineHarnessModels')
    .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
    .collect();
}

/** @deprecated Transition fallback; remove with the old table. */
function readLegacyRow(ctx: QueryCtx | MutationCtx, machineId: string) {
  return ctx.db
    .query('chatroom_machineAvailableModels')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
}

function toRecord(rows: HarnessRow[]): Record<string, string[]> {
  return Object.fromEntries(rows.map((row) => [row.agentHarness, row.models]));
}

function storedRecord(rows: HarnessRow[], legacy: Awaited<ReturnType<typeof readLegacyRow>>) {
  return rows.length > 0 ? toRecord(rows) : legacy?.availableModels;
}

async function deleteLegacyRow(
  ctx: MutationCtx,
  legacy: Awaited<ReturnType<typeof readLegacyRow>>
) {
  if (legacy) await ctx.db.delete('chatroom_machineAvailableModels', legacy._id);
}

function isNonEmptyList(list: string[] | undefined): boolean {
  return list !== undefined && list.length > 0;
}

/** A stored non-empty list survives an empty or absent replacement. */
function keepsStoredList(stored: string[] | undefined, reported: string[] | undefined): boolean {
  return isNonEmptyList(stored) && !isNonEmptyList(reported);
}

/**
 * Omitted ⇒ every harness counts as installed, so a caller that supplies no
 * harness list can never delete a stored list. Both callers pass installed names.
 */
function isHarnessInstalled(installed: ReadonlySet<string> | undefined, harness: string): boolean {
  return installed === undefined || installed.has(harness);
}

function applyProtectedHarnessPolicy(
  next: Record<string, string[]>,
  stored: string[] | undefined,
  harness: string,
  installed: ReadonlySet<string> | undefined
): void {
  if (!isHarnessInstalled(installed, harness)) {
    delete next[harness];
    return;
  }
  if (stored === undefined) return;
  if (keepsStoredList(stored, next[harness])) next[harness] = stored;
}

/** Persistence policy for local discovery lists and whole-map replacement. */
function applyModelWritePolicy(
  stored: Record<string, string[]> | undefined,
  incoming: Record<string, string[]>,
  installedHarnesses: readonly string[] | undefined
): Record<string, string[]> {
  if (!stored) return incoming;
  const installed = installedHarnesses ? new Set(installedHarnesses) : undefined;
  const next = { ...incoming };
  for (const harness of LOCAL_DISCOVERY_ONLY) {
    applyProtectedHarnessPolicy(next, stored[harness], harness, installed);
  }
  return next;
}

export async function getMachineAvailableModels(
  ctx: QueryCtx | MutationCtx,
  machineId: string
): Promise<Record<string, string[]> | undefined> {
  const rows = await listHarnessRows(ctx, machineId);
  if (rows.length > 0) return toRecord(rows);
  return (await readLegacyRow(ctx, machineId))?.availableModels;
}

export async function getMachineHarnessModels(
  ctx: QueryCtx | MutationCtx,
  machineId: string,
  harness: string
): Promise<string[] | undefined> {
  const row = await ctx.db
    .query('chatroom_machineHarnessModels')
    .withIndex('by_machine_harness', (q) =>
      q.eq('machineId', machineId).eq('agentHarness', harness)
    )
    .first();
  if (row) return row.models;
  return (await readLegacyRow(ctx, machineId))?.availableModels[harness];
}

async function writeHarnessRow(
  ctx: MutationCtx,
  machineId: string,
  agentHarness: string,
  models: string[],
  row: HarnessRow | undefined,
  updatedAt: number
): Promise<void> {
  if (!row) {
    await ctx.db.insert('chatroom_machineHarnessModels', {
      machineId,
      agentHarness,
      models,
      updatedAt,
    });
  } else if (JSON.stringify(row.models) !== JSON.stringify(models)) {
    await ctx.db.patch('chatroom_machineHarnessModels', row._id, { models, updatedAt });
  }
}

async function deleteMissingHarnessRows(
  ctx: MutationCtx,
  rows: HarnessRow[],
  next: Record<string, string[]>
): Promise<void> {
  const nextKeys = new Set(Object.keys(next));
  for (const row of rows) {
    if (!nextKeys.has(row.agentHarness)) {
      await ctx.db.delete('chatroom_machineHarnessModels', row._id);
    }
  }
}

/** Write per-harness diffs and skip JSON-equal lists to avoid subscription invalidation. */
async function writeHarnessRows(
  ctx: MutationCtx,
  machineId: string,
  rows: HarnessRow[],
  next: Record<string, string[]>
): Promise<void> {
  const byHarness = new Map(rows.map((row) => [row.agentHarness, row]));
  const now = Date.now();
  for (const [agentHarness, models] of Object.entries(next)) {
    await writeHarnessRow(ctx, machineId, agentHarness, models, byHarness.get(agentHarness), now);
  }
  await deleteMissingHarnessRows(ctx, rows, next);
}

export async function upsertMachineAvailableModels(
  ctx: MutationCtx,
  machineId: string,
  availableModels: Record<string, string[]>,
  options?: { installedHarnesses?: readonly string[] | undefined }
): Promise<Record<string, string[]>> {
  const rows = await listHarnessRows(ctx, machineId);
  const legacy = await readLegacyRow(ctx, machineId);
  const next = applyModelWritePolicy(
    storedRecord(rows, legacy),
    availableModels,
    options?.installedHarnesses
  );
  await writeHarnessRows(ctx, machineId, rows, next);
  await deleteLegacyRow(ctx, legacy);
  return next;
}

export async function deleteMachineAvailableModels(
  ctx: MutationCtx,
  machineId: string
): Promise<void> {
  for (const row of await listHarnessRows(ctx, machineId)) {
    await ctx.db.delete('chatroom_machineHarnessModels', row._id);
  }
  const legacy = await readLegacyRow(ctx, machineId);
  if (legacy) await ctx.db.delete('chatroom_machineAvailableModels', legacy._id);
}
