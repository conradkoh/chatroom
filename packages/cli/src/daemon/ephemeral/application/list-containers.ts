/**
 * List fleet containers.
 *
 * Records come from the state file. The runtime supplies live status. When the
 * runtime is unreachable the function still returns the recorded view with a
 * diagnostic warning, so `list` never hangs and never fails on a dead Docker.
 */

import type { BaseDeps } from '../deps.js';
import { socketPath } from '../paths.js';
import type { FleetContainerView } from '../protocol.js';
import type { FleetRuntimeContainer } from '../runtime/runtime-port.js';
import { mergeFleet } from '../state/merge.js';
import { readFleetState } from '../state/state-store.js';

/** Merge fleet records with the runtime view. */
// fallow-ignore-next-line complexity
export async function listFleetContainers(deps: BaseDeps): Promise<FleetContainerView[]> {
  const { state, warning } = await readFleetState(deps.homeDir);
  if (warning !== undefined) deps.warn?.(warning);

  let runtimes: FleetRuntimeContainer[] = [];
  try {
    runtimes = await deps.runtime.listFleetContainers();
  } catch {
    deps.warn?.('Cannot reach the container runtime; showing recorded containers only.');
  }

  return mergeFleet(state.containers, runtimes, socketPath(deps.homeDir));
}
