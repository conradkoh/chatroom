/**
 * Machine available models — the single owner of `chatroom_machineAvailableModels`.
 *
 * The daemon-discovered model catalog is large (~265 KB per machine), so it lives
 * in its own table instead of on `chatroom_machineCapabilities`. That keeps
 * capability-row readers (listMachines, getMachineCapabilities) from paying for it.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { LOCAL_DISCOVERY_ONLY_HARNESSES } from '../../entities/harness/model-catalog';

const LOCAL_DISCOVERY_ONLY: ReadonlySet<string> = new Set(LOCAL_DISCOVERY_ONLY_HARNESSES);

type ModelsRow = Doc<'chatroom_machineAvailableModels'>;

function findModelsRow(ctx: QueryCtx | MutationCtx, machineId: string) {
  return ctx.db
    .query('chatroom_machineAvailableModels')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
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
 * harness list can never delete a stored list. Both current callers (`register`
 * and `refreshCapabilities`) pass the machine's full `availableHarnesses`, so
 * this is a safety net rather than a live path.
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

/**
 * Persistence policy for the machine model catalog.
 *
 * A daemon released before local Codex discovery overlays the retired server
 * `[]` onto its local list and pushes it. For a local-discovery harness that
 * must never erase the last known good list: keep the stored list when the
 * harness is installed and the incoming list is empty or absent; delete it only
 * when the harness is no longer installed; replace exactly when the incoming
 * list is non-empty. Every other harness keeps whole-map replacement.
 *
 * The one read that `upsertMachineAvailableModels` already needs for the
 * JSON-equal check feeds the policy, so the guard adds no query; the policy is
 * idempotent, so concurrent writers cannot resurrect or erase a list by
 * arriving in an unexpected order.
 */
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
  const row = await findModelsRow(ctx, machineId);
  return row?.availableModels;
}

/**
 * Idempotent. Skips the write when the stored catalog is JSON-equal (no-op
 * writes still invalidate subscriptions).
 */
async function writeModelsRow(
  ctx: MutationCtx,
  machineId: string,
  existing: ModelsRow | null,
  next: Record<string, string[]>
): Promise<void> {
  if (!existing) {
    await ctx.db.insert('chatroom_machineAvailableModels', {
      machineId,
      availableModels: next,
      updatedAt: Date.now(),
    });
    return;
  }
  if (JSON.stringify(existing.availableModels) === JSON.stringify(next)) return;
  await ctx.db.patch('chatroom_machineAvailableModels', existing._id, {
    availableModels: next,
    updatedAt: Date.now(),
  });
}

/**
 * Apply the write policy and persist. Returns the map that is now stored, after
 * the policy — callers report counts from this, never from the payload the
 * daemon sent.
 */
export async function upsertMachineAvailableModels(
  ctx: MutationCtx,
  machineId: string,
  availableModels: Record<string, string[]>,
  options?: { installedHarnesses?: readonly string[] | undefined }
): Promise<Record<string, string[]>> {
  const existing = await findModelsRow(ctx, machineId);
  const next = applyModelWritePolicy(
    existing?.availableModels,
    availableModels,
    options?.installedHarnesses
  );
  await writeModelsRow(ctx, machineId, existing, next);
  return next;
}

export async function deleteMachineAvailableModels(
  ctx: MutationCtx,
  machineId: string
): Promise<void> {
  const existing = await findModelsRow(ctx, machineId);
  if (existing) await ctx.db.delete('chatroom_machineAvailableModels', existing._id);
}
