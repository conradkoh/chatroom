/**
 * Host power poller — unit tests.
 *
 * Uses a fake probe port and a fake report port: no OS call, no backend call.
 */

import { describe, expect, it, vi } from 'vitest';

import { createHostPowerPoller } from './host-power-polling.js';
import type { HostPowerReading, ReportedHostPower } from '../entities/host-power.js';

function createHarness(readings: HostPowerReading[]) {
  const report = vi.fn(async (_reading: ReportedHostPower) => {});
  const read = vi.fn(async () => {
    const next = readings.shift();
    if (!next) throw new Error('no reading queued');
    return next;
  });
  const onError = vi.fn();

  const poller = createHostPowerPoller({
    probe: { read },
    report: { report },
    onError,
  });

  return { poller, read, report, onError };
}

describe('createHostPowerPoller', () => {
  it('reports the first reading that has a battery', async () => {
    const { poller, report } = createHarness([{ batteryPercent: 82, onAcPower: true }]);

    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ batteryPercent: 82, onAcPower: true });
  });

  it('does not report an equal reading again', async () => {
    const { poller, report } = createHarness([
      { batteryPercent: 82, onAcPower: true },
      { batteryPercent: 82, onAcPower: true },
    ]);

    await poller.pollOnce();
    await expect(poller.pollOnce()).resolves.toBe('unchanged');
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('reports a 1-point change and ignores a change under 1 point', async () => {
    const { poller, report } = createHarness([
      { batteryPercent: 82, onAcPower: false },
      { batteryPercent: 82.4, onAcPower: false },
      { batteryPercent: 81, onAcPower: false },
    ]);

    await poller.pollOnce();
    await expect(poller.pollOnce()).resolves.toBe('unchanged');
    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith({ batteryPercent: 81, onAcPower: false });
  });

  it('reports an AC change even when the percentage is equal', async () => {
    const { poller, report } = createHarness([
      { batteryPercent: 82, onAcPower: true },
      { batteryPercent: 82, onAcPower: false },
    ]);

    await poller.pollOnce();
    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenLastCalledWith({ batteryPercent: 82, onAcPower: false });
  });

  it('returns no_battery for a machine with no battery and never reports it', async () => {
    const { poller, report } = createHarness([
      { batteryPercent: null, onAcPower: true },
      { batteryPercent: null, onAcPower: null },
    ]);

    await expect(poller.pollOnce()).resolves.toBe('no_battery');
    await expect(poller.pollOnce()).resolves.toBe('no_battery');
    expect(report).not.toHaveBeenCalled();
  });

  it('reports an unknown AC state as null and a later boolean change', async () => {
    const { poller, report } = createHarness([
      { batteryPercent: 50, onAcPower: null },
      { batteryPercent: 50, onAcPower: true },
    ]);

    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenLastCalledWith({ batteryPercent: 50, onAcPower: null });
    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenLastCalledWith({ batteryPercent: 50, onAcPower: true });
  });

  it('returns failed and calls onError once when the probe rejects', async () => {
    const report = vi.fn(async () => {});
    const onError = vi.fn();
    const poller = createHostPowerPoller({
      probe: { read: async () => Promise.reject(new Error('probe failed')) },
      report: { report },
      onError,
    });

    await expect(poller.pollOnce()).resolves.toBe('failed');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  it('returns failed on a report rejection and reports again on the next equal reading', async () => {
    const report = vi
      .fn<(reading: ReportedHostPower) => Promise<void>>()
      .mockRejectedValueOnce(new Error('backend down'))
      .mockResolvedValue(undefined);
    const onError = vi.fn();
    const read = vi.fn(async (): Promise<HostPowerReading> => ({
      batteryPercent: 82,
      onAcPower: true,
    }));
    const poller = createHostPowerPoller({ probe: { read }, report: { report }, onError });

    await expect(poller.pollOnce()).resolves.toBe('failed');
    expect(onError).toHaveBeenCalledTimes(1);
    await expect(poller.pollOnce()).resolves.toBe('reported');
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('skips an overlapping poll while the first is still in flight', async () => {
    let releaseProbe!: (reading: HostPowerReading) => void;
    const firstReading = new Promise<HostPowerReading>((resolve) => (releaseProbe = resolve));
    const read = vi.fn(() => firstReading);
    const report = vi.fn(async () => {});
    const poller = createHostPowerPoller({ probe: { read }, report: { report } });

    const first = poller.pollOnce();
    await expect(poller.pollOnce()).resolves.toBe('unchanged');
    releaseProbe({ batteryPercent: 82, onAcPower: true });
    await expect(first).resolves.toBe('reported');

    expect(read).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
