/**
 * Resolve an ephemeral machine id to the full runtime id.
 *
 * `create` and `list` report the runtime short id as `machineId`, and `ping`
 * and `delete` accept that value. The record and the runtime keep the full id,
 * so one lookup maps either form before any Docker call.
 *
 * An id is one full id or a prefix of at least four characters. A short id is
 * the 12-character prefix. When more than one machine matches, the caller gets
 * a named cause instead of the first match, so a delete cannot hit the wrong
 * machine.
 */

import type { BaseDeps } from '../deps.js';
import { FleetCauseError } from '../runtime/errors.js';
import { readFleetState } from '../state/state-store.js';

const MIN_PREFIX_LENGTH = 4;

function matches(candidate: string, machineId: string): boolean {
  return (
    candidate === machineId ||
    (machineId.length >= MIN_PREFIX_LENGTH && candidate.startsWith(machineId))
  );
}

/** Every distinct id that matches one input, from either source. */
function matchingIds(candidates: Iterable<string>, machineId: string): string[] {
  return [...new Set(candidates)].filter((id) => matches(id, machineId));
}

function ambiguousId(machineId: string): FleetCauseError {
  return new FleetCauseError(
    'unknown-machine',
    `More than one ephemeral machine matches ${machineId}. Use a longer id.`,
    ['Run: chatroom ephemeral machine list']
  );
}

/** Every runtime id in this scope, or undefined when Docker cannot answer. */
async function runtimeIds(deps: BaseDeps, fleetId: string): Promise<string[] | undefined> {
  try {
    return (await deps.runtime.listFleetMachines(fleetId)).map((machine) => machine.id);
  } catch {
    return undefined;
  }
}

/** One id, or null when none match. More than one match is ambiguous. */
function single(ids: string[], machineId: string): string | null {
  if (ids.length > 1) throw ambiguousId(machineId);
  return ids[0] ?? null;
}

/** Return the full runtime id, or null when no fleet machine matches. */
export async function resolveRuntimeId(deps: BaseDeps, machineId: string): Promise<string | null> {
  const { state } = await readFleetState(deps.homeDir, deps.convexUrl);
  const records = matchingIds(
    Object.values(state.machines).map((record) => record.id),
    machineId
  );
  // Two records already prove ambiguity. Stop before any Docker call.
  if (records.length > 1) throw ambiguousId(machineId);

  const runtimes = await runtimeIds(deps, state.fleetId);
  // Docker may be down. The records still resolve the id.
  if (runtimes === undefined) return records[0] ?? null;

  return single([...new Set([...records, ...matchingIds(runtimes, machineId)])], machineId);
}
