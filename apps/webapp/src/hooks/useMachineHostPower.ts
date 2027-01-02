'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionQuery } from 'convex-helpers/react/sessions';

/** Last reported host power reading for one machine. */
export interface MachineHostPower {
  /** Battery charge 0 to 100. */
  batteryPercent: number;
  /** true = on AC power; false = on battery; null = no AC signal reported. */
  onAcPower: boolean | null;
}

/**
 * Returns the last reported host power reading for one machine.
 * `undefined` while loading or while the machine id is null; `null` when the
 * machine has no battery, has not reported yet, or the session cannot read it.
 */
export function useMachineHostPower(machineId: string | null): MachineHostPower | null | undefined {
  return useSessionQuery(api.machines.getMachineHostPower, machineId ? { machineId } : 'skip');
}
