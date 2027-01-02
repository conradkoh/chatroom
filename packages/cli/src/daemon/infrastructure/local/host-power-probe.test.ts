/**
 * Host power probe adapter — unit tests.
 *
 * Exercises the parsers and the adapter through fake ports only: no test starts
 * a process or reads a real `/sys/class/power_supply`.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  createHostPowerProbe,
  parseLinuxPowerSupplies,
  parsePmsetOutput,
  parseWindowsBatteryOutput,
  type HostPowerExecError,
  type HostPowerExecFile,
  type LinuxPowerSupply,
} from './host-power-probe.js';

// Captured on the macOS host that built this change: `pmset -g batt`, on AC, fully charged.
const LIVE_PMSET_OUTPUT = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=35717219)\t100%; charged; 0:00 remaining present: true`;

function fakeExecFile(outcome: string | HostPowerExecError) {
  const calls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const execFile: HostPowerExecFile = (file, args, options, callback) => {
    calls.push({ file, args, options });
    if (typeof outcome === 'string') callback(null, outcome, '');
    else callback(outcome, '', '');
  };
  return { execFile, calls };
}

function supply(overrides: Partial<LinuxPowerSupply> = {}): LinuxPowerSupply {
  return { type: null, capacity: null, status: null, online: null, ...overrides };
}

describe('parsePmsetOutput', () => {
  it('reads the live AC fixture: 100 percent on AC power', () => {
    expect(parsePmsetOutput(LIVE_PMSET_OUTPUT)).toEqual({
      batteryPercent: 100,
      onAcPower: true,
    });
  });

  it('reads a discharging battery as on battery power', () => {
    const stdout = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=35717219)\t82%; discharging; 2:10 remaining present: true`;

    expect(parsePmsetOutput(stdout)).toEqual({ batteryPercent: 82, onAcPower: false });
  });

  it('reports no battery for a desktop AC-only output', () => {
    expect(parsePmsetOutput(`Now drawing from 'AC Power'\n`)).toEqual({
      batteryPercent: null,
      onAcPower: true,
    });
  });

  it('reports no AC signal for an unknown source name', () => {
    const stdout = `Now drawing from 'Unknown Source'
 -InternalBattery-0 (id=1)\t50%; discharging; present: true`;

    expect(parsePmsetOutput(stdout)).toEqual({ batteryPercent: 50, onAcPower: null });
  });
});

describe('parseWindowsBatteryOutput', () => {
  it('reads a single CIM object on AC power', () => {
    expect(parseWindowsBatteryOutput('{"EstimatedChargeRemaining":87,"BatteryStatus":2}')).toEqual({
      batteryPercent: 87,
      onAcPower: true,
    });
  });

  it('reads the first row of an array result', () => {
    const stdout = JSON.stringify([
      { EstimatedChargeRemaining: 64, BatteryStatus: 1 },
      { EstimatedChargeRemaining: 99, BatteryStatus: 2 },
    ]);

    expect(parseWindowsBatteryOutput(stdout)).toEqual({ batteryPercent: 64, onAcPower: false });
  });

  it('treats empty output as no battery', () => {
    expect(parseWindowsBatteryOutput('   ')).toEqual({ batteryPercent: null, onAcPower: null });
  });

  it('maps the documented AC and battery status codes', () => {
    const read = (BatteryStatus: number) =>
      parseWindowsBatteryOutput(JSON.stringify({ EstimatedChargeRemaining: 70, BatteryStatus }));

    for (const status of [2, 3, 6, 7, 8, 9, 11]) {
      expect(read(status).onAcPower, `status ${status}`).toBe(true);
    }
    for (const status of [1, 4, 5]) {
      expect(read(status).onAcPower, `status ${status}`).toBe(false);
    }
    expect(read(10).onAcPower).toBeNull();
  });

  it('returns null for an invalid percentage', () => {
    expect(parseWindowsBatteryOutput('{"EstimatedChargeRemaining":150,"BatteryStatus":2}')).toEqual(
      { batteryPercent: null, onAcPower: true }
    );
    expect(
      parseWindowsBatteryOutput('{"EstimatedChargeRemaining":"unknown","BatteryStatus":2}')
    ).toEqual({ batteryPercent: null, onAcPower: true });
  });
});

describe('parseLinuxPowerSupplies', () => {
  it('reads BAT0 capacity with an online AC supply', () => {
    const supplies = [
      supply({ type: 'Battery', capacity: '87', status: 'Discharging' }),
      supply({ type: 'Mains', online: '1' }),
    ];

    expect(parseLinuxPowerSupplies(supplies)).toEqual({ batteryPercent: 87, onAcPower: true });
  });

  it('reports offline when the AC supply online file is 0', () => {
    const supplies = [
      supply({ type: 'Battery', capacity: '87', status: 'Discharging' }),
      supply({ type: 'Mains', online: '0' }),
    ];

    expect(parseLinuxPowerSupplies(supplies)).toEqual({ batteryPercent: 87, onAcPower: false });
  });

  it('derives AC state from battery status when no AC supply exists', () => {
    expect(
      parseLinuxPowerSupplies([supply({ type: 'Battery', capacity: '42', status: 'Discharging' })])
    ).toEqual({ batteryPercent: 42, onAcPower: false });

    expect(
      parseLinuxPowerSupplies([supply({ type: 'Battery', capacity: '42', status: 'Charging' })])
    ).toEqual({ batteryPercent: 42, onAcPower: true });
  });

  it('reports no battery when no Battery supply exists', () => {
    const supplies = [supply({ type: 'Mains', online: '1' })];

    expect(parseLinuxPowerSupplies(supplies)).toEqual({
      batteryPercent: null,
      onAcPower: true,
    });
  });

  it('keeps a valid zero capacity as 0, not null', () => {
    const supplies = [
      supply({ type: 'Battery', capacity: '0', status: 'Discharging' }),
      supply({ type: 'Mains', online: '0' }),
    ];

    expect(parseLinuxPowerSupplies(supplies)).toEqual({ batteryPercent: 0, onAcPower: false });
  });
});

describe('createHostPowerProbe', () => {
  it('runs pmset with an argument array on macOS', async () => {
    const { execFile, calls } = fakeExecFile(LIVE_PMSET_OUTPUT);
    const probe = createHostPowerProbe({ platform: 'darwin', execFile });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 100, onAcPower: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('/usr/bin/pmset');
    expect(calls[0]?.args).toEqual(['-g', 'batt']);
    expect(calls[0]?.options).toMatchObject({
      timeout: 10_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
  });

  it('runs PowerShell on Windows', async () => {
    const { execFile, calls } = fakeExecFile('{"EstimatedChargeRemaining":73,"BatteryStatus":2}');
    const probe = createHostPowerProbe({ platform: 'win32', execFile });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 73, onAcPower: true });
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.args[0]).toBe('-NoProfile');
  });

  it('reads the Linux sysfs paths and starts no process', async () => {
    const files: Record<string, string> = {
      '/sys/class/power_supply/BAT0/type': 'Battery',
      '/sys/class/power_supply/BAT0/capacity': '87',
      '/sys/class/power_supply/BAT0/status': 'Discharging',
      '/sys/class/power_supply/AC/type': 'Mains',
      '/sys/class/power_supply/AC/online': '0',
    };
    const execFile = vi.fn<HostPowerExecFile>();
    const probe = createHostPowerProbe({
      platform: 'linux',
      execFile,
      readDirectory: async () => ['BAT0', 'AC'],
      readTextFile: async (path) => {
        const value = files[path];
        if (value === undefined) throw new Error(`ENOENT ${path}`);
        return `${value}\n`;
      },
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 87, onAcPower: false });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('reports no battery when the Linux power_supply directory is missing', async () => {
    const probe = createHostPowerProbe({
      platform: 'linux',
      execFile: vi.fn<HostPowerExecFile>(),
      readDirectory: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      readTextFile: async () => '',
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: null, onAcPower: null });
  });

  it('reports nothing for an unknown platform', async () => {
    const execFile = vi.fn<HostPowerExecFile>();
    const probe = createHostPowerProbe({
      platform: 'freebsd' as NodeJS.Platform,
      execFile,
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: null, onAcPower: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('rejects when the probe command fails', async () => {
    const { execFile } = fakeExecFile(Object.assign(new Error('boom'), { code: 1 }));
    const probe = createHostPowerProbe({ platform: 'darwin', execFile });

    await expect(probe.read()).rejects.toThrow('boom');
  });
});
