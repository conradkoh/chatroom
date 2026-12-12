/**
 * List ephemeral machines.
 *
 * Records come from the state file. The runtime supplies live status. When the
 * runtime is unreachable the function still returns the recorded view with a
 * diagnostic warning, so `list` never hangs and never fails on a dead Docker.
 */

import type { BaseDeps } from '../deps.js';
import { socketPath } from '../paths.js';
import type { FleetMachineView } from '../protocol.js';
import type { FleetRuntimeMachine } from '../runtime/runtime-port.js';
import { mergeFleet } from '../state/merge.js';
import { readFleetState } from '../state/state-store.js';

/** Merge fleet records with the runtime view for one scope. */
// fallow-ignore-next-line complexity
export async function listFleetMachines(deps: BaseDeps): Promise<FleetMachineView[]> {
  const { state, warning } = await readFleetState(deps.homeDir, deps.convexUrl);
  if (warning !== undefined) deps.warn?.(warning);

  let runtimes: FleetRuntimeMachine[] = [];
  try {
    runtimes = await deps.runtime.listFleetMachines(state.fleetId);
  } catch {
    deps.warn?.('Cannot reach the Docker runtime; showing recorded machines only.');
  }

  return mergeFleet(state.machines, runtimes, socketPath(deps.homeDir, deps.convexUrl));
}
