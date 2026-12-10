/**
 * Resolve an ephemeral machine id to the full runtime id.
 *
 * `create` and `list` report the runtime short id as `machineId`, and `ping`
 * and `delete` accept that value. The record and the runtime keep the full id,
 * so one lookup maps either form before any Docker call.
 */

import type { BaseDeps } from '../deps.js';
import { shortIdOf } from '../protocol.js';
import { readFleetState } from '../state/state-store.js';

function matches(candidate: string, machineId: string): boolean {
  return candidate === machineId || shortIdOf(candidate) === machineId;
}

/** Return the full runtime id, or null when no fleet machine matches. */
// fallow-ignore-next-line complexity
export async function resolveRuntimeId(deps: BaseDeps, machineId: string): Promise<string | null> {
  const { state } = await readFleetState(deps.homeDir);
  const record = Object.values(state.machines).find((entry) => matches(entry.id, machineId));
  if (record !== undefined) return record.id;

  try {
    const runtimes = await deps.runtime.listFleetMachines();
    const runtime = runtimes.find(
      (entry) =>
        matches(entry.id, machineId) || (machineId.length >= 4 && entry.id.startsWith(machineId))
    );
    return runtime?.id ?? null;
  } catch {
    return null;
  }
}
