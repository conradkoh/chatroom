import {
  shouldReportHostPower,
  type HostPowerProbePort,
  type HostPowerReportPort,
  type ReportedHostPower,
} from '../entities/host-power.js';

export type HostPowerPollOutcome = 'reported' | 'unchanged' | 'no_battery' | 'skipped' | 'failed';

export interface HostPowerPollerDeps {
  probe: HostPowerProbePort;
  report: HostPowerReportPort;
  onError?: ((error: unknown) => void) | undefined;
}

export interface HostPowerPoller {
  /** One poll: read, report a reportable change, remember it. Never throws. */
  pollOnce(): Promise<HostPowerPollOutcome>;
}

export function createHostPowerPoller(deps: HostPowerPollerDeps): HostPowerPoller {
  let lastReported: ReportedHostPower | null = null;
  let inFlight = false;

  async function poll(): Promise<HostPowerPollOutcome> {
    const reading = await deps.probe.read();
    if (!shouldReportHostPower(lastReported, reading)) {
      return reading.batteryPercent === null ? 'no_battery' : 'unchanged';
    }
    await deps.report.report(reading);
    lastReported = reading;
    return 'reported';
  }

  return {
    async pollOnce() {
      if (inFlight) return 'skipped';
      inFlight = true;
      try {
        return await poll();
      } catch (error) {
        deps.onError?.(error);
        return 'failed';
      } finally {
        inFlight = false;
      }
    },
  };
}
