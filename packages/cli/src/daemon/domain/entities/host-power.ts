/** Host power facts a machine reports: battery charge and AC connection. */
export interface HostPowerReading {
  /** Battery charge 0-100; null when the machine has no battery (not reported). */
  batteryPercent: number | null;
  /** true = on AC power; false = on battery; null = the platform gave no AC signal. */
  onAcPower: boolean | null;
}

/** A reading with a battery, ready to report. */
export interface ReportedHostPower {
  batteryPercent: number;
  onAcPower: boolean | null;
}

export interface HostPowerProbePort {
  read(): Promise<HostPowerReading>;
}

export interface HostPowerReportPort {
  report(reading: ReportedHostPower): Promise<void>;
}

/**
 * True when `next` must go to the backend: the first battery reading, an AC
 * change, or a battery change of at least 1 point. A reading with no battery
 * (batteryPercent null) is never reported.
 */
export function shouldReportHostPower(
  previous: ReportedHostPower | null,
  next: HostPowerReading
): next is ReportedHostPower {
  if (next.batteryPercent === null) return false;
  if (previous === null) return true;
  if (previous.onAcPower !== next.onAcPower) return true;
  return Math.abs(previous.batteryPercent - next.batteryPercent) >= 1;
}
