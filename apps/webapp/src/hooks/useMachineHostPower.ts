'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionReturnType } from 'convex/server';
import { useSessionQuery } from 'convex-helpers/react/sessions';

/**
 * Last reported host power reading for one machine, derived from the query.
 * `batteryPercent` is 0 to 100; `onAcPower` is null when the platform gave no AC signal.
 */
export type MachineHostPower = NonNullable<
  FunctionReturnType<typeof api.machines.getMachineHostPower>
>;

/**
 * Returns the last reported host power reading for one machine.
 * `undefined` while loading or while the machine id is null; `null` when the
 * machine has no battery, has not reported yet, or the session cannot read it.
 */
export function useMachineHostPower(machineId: string | null): MachineHostPower | null | undefined {
  return useSessionQuery(api.machines.getMachineHostPower, machineId ? { machineId } : 'skip');
}
