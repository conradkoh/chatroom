/**
 * Host power probe adapter — unit tests.
 *
 * Drives `createHostPowerProbe` through its injected ports: no test starts a
 * process or reads a real `/sys/class/power_supply`.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  createHostPowerProbe,
  type HostPowerExecError,
  type HostPowerExecFile,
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

function pmsetProbe(stdout: string) {
  return createHostPowerProbe({ platform: 'darwin', execFile: fakeExecFile(stdout).execFile });
}

function windowsProbe(stdout: string) {
  return createHostPowerProbe({ platform: 'win32', execFile: fakeExecFile(stdout).execFile });
}

interface FakeSupply {
  type?: string;
  capacity?: string;
  status?: string;
  online?: string;
}

/** Build a Linux probe over in-memory `power_supply` entries; absent files raise ENOENT. */
function linuxProbe(supplies: Record<string, FakeSupply>) {
  const files: Record<string, string> = {};
  for (const [name, values] of Object.entries(supplies)) {
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) files[`/sys/class/power_supply/${name}/${key}`] = value;
    }
  }
  return createHostPowerProbe({
    platform: 'linux',
    execFile: vi.fn<HostPowerExecFile>(),
    readDirectory: async () => Object.keys(supplies),
    readTextFile: async (path) => {
      const value = files[path];
      if (value === undefined) {
        throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' });
      }
      return `${value}\n`;
    },
  });
}

describe('macOS pmset reader', () => {
  it('reads the live AC fixture: 100 percent on AC power', async () => {
    await expect(pmsetProbe(LIVE_PMSET_OUTPUT).read()).resolves.toEqual({
      batteryPercent: 100,
      onAcPower: true,
    });
  });

  it('reads a discharging battery as on battery power', async () => {
    const stdout = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=35717219)\t82%; discharging; 2:10 remaining present: true`;

    await expect(pmsetProbe(stdout).read()).resolves.toEqual({
      batteryPercent: 82,
      onAcPower: false,
    });
  });

  it('reports no battery for a desktop AC-only output', async () => {
    await expect(pmsetProbe(`Now drawing from 'AC Power'\n`).read()).resolves.toEqual({
      batteryPercent: null,
      onAcPower: true,
    });
  });

  it('reports no AC signal for an unknown source name', async () => {
    const stdout = `Now drawing from 'Unknown Source'
 -InternalBattery-0 (id=1)\t50%; discharging; present: true`;

    await expect(pmsetProbe(stdout).read()).resolves.toEqual({
      batteryPercent: 50,
      onAcPower: null,
    });
  });
});

describe('Windows CIM reader', () => {
  it('reads a single CIM object on AC power', async () => {
    await expect(
      windowsProbe('{"EstimatedChargeRemaining":87,"BatteryStatus":2}').read()
    ).resolves.toEqual({
      batteryPercent: 87,
      onAcPower: true,
    });
  });

  it('reads the first row of an array result', async () => {
    const stdout = JSON.stringify([
      { EstimatedChargeRemaining: 64, BatteryStatus: 1 },
      { EstimatedChargeRemaining: 99, BatteryStatus: 2 },
    ]);

    await expect(windowsProbe(stdout).read()).resolves.toEqual({
      batteryPercent: 64,
      onAcPower: false,
    });
  });

  it('treats empty output as no battery', async () => {
    await expect(windowsProbe('   ').read()).resolves.toEqual({
      batteryPercent: null,
      onAcPower: null,
    });
  });

  it('maps the documented AC and battery status codes', async () => {
    const read = (BatteryStatus: number) =>
      windowsProbe(JSON.stringify({ EstimatedChargeRemaining: 70, BatteryStatus })).read();

    for (const status of [2, 3, 6, 7, 8, 9, 11]) {
      await expect(read(status), `status ${status}`).resolves.toMatchObject({ onAcPower: true });
    }
    for (const status of [1, 4, 5]) {
      await expect(read(status), `status ${status}`).resolves.toMatchObject({ onAcPower: false });
    }
    await expect(read(10)).resolves.toMatchObject({ onAcPower: null });
  });

  it('returns null for an invalid percentage', async () => {
    await expect(
      windowsProbe('{"EstimatedChargeRemaining":150,"BatteryStatus":2}').read()
    ).resolves.toEqual({ batteryPercent: null, onAcPower: true });
    await expect(
      windowsProbe('{"EstimatedChargeRemaining":"unknown","BatteryStatus":2}').read()
    ).resolves.toEqual({ batteryPercent: null, onAcPower: true });
  });
});

describe('Linux sysfs reader', () => {
  it('reads BAT0 capacity with an online AC supply', async () => {
    const probe = linuxProbe({
      BAT0: { type: 'Battery', capacity: '87', status: 'Discharging' },
      AC: { type: 'Mains', online: '1' },
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 87, onAcPower: true });
  });

  it('reports offline when the AC supply online file is 0', async () => {
    const probe = linuxProbe({
      BAT0: { type: 'Battery', capacity: '87', status: 'Discharging' },
      AC: { type: 'Mains', online: '0' },
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 87, onAcPower: false });
  });

  it('derives AC state from battery status when no AC supply exists', async () => {
    await expect(
      linuxProbe({ BAT0: { type: 'Battery', capacity: '42', status: 'Discharging' } }).read()
    ).resolves.toEqual({ batteryPercent: 42, onAcPower: false });

    await expect(
      linuxProbe({ BAT0: { type: 'Battery', capacity: '42', status: 'Charging' } }).read()
    ).resolves.toEqual({ batteryPercent: 42, onAcPower: true });
  });

  it('reports no battery when no Battery supply exists', async () => {
    await expect(linuxProbe({ AC: { type: 'Mains', online: '1' } }).read()).resolves.toEqual({
      batteryPercent: null,
      onAcPower: true,
    });
  });

  it('keeps a valid zero capacity as 0, not null', async () => {
    const probe = linuxProbe({
      BAT0: { type: 'Battery', capacity: '0', status: 'Discharging' },
      AC: { type: 'Mains', online: '0' },
    });

    await expect(probe.read()).resolves.toEqual({ batteryPercent: 0, onAcPower: false });
  });

  it('reads the absolute sysfs paths and starts no process', async () => {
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
        if (value === undefined) {
          throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' });
        }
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

  it('rejects when the Linux directory read fails for a reason other than missing', async () => {
    const probe = createHostPowerProbe({
      platform: 'linux',
      execFile: vi.fn<HostPowerExecFile>(),
      readDirectory: async () => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      },
      readTextFile: async () => '',
    });

    await expect(probe.read()).rejects.toThrow('EACCES');
  });

  it('rejects when a Linux supply file read fails for a reason other than missing', async () => {
    const probe = createHostPowerProbe({
      platform: 'linux',
      execFile: vi.fn<HostPowerExecFile>(),
      readDirectory: async () => ['BAT0'],
      readTextFile: async (path) => {
        if (path.endsWith('/type')) return 'Battery\n';
        throw Object.assign(new Error(`EACCES ${path}`), { code: 'EACCES' });
      },
    });

    await expect(probe.read()).rejects.toThrow('EACCES');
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
