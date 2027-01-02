/**
 * Host power probe — the machine-local battery percentage and AC state reader.
 *
 * One process read per poll on macOS (`pmset -g batt`) and Windows (a PowerShell
 * `Win32_Battery` CIM query); Linux reads the kernel `power_supply` class files
 * directly and starts no process. A machine with no battery answers with
 * `batteryPercent: null`; the reading is never `0` for a missing battery.
 */

import { execFile as nodeExecFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';

import type { HostPowerProbePort, HostPowerReading } from '../../domain/entities/host-power.js';

const PROBE_EXEC_OPTIONS = {
  encoding: 'utf8',
  timeout: 10_000,
  killSignal: 'SIGKILL',
  maxBuffer: 64 * 1024,
  windowsHide: true,
} as const;

type ProbeExecOptions = typeof PROBE_EXEC_OPTIONS;

export interface HostPowerExecError extends Error {
  code?: string | number | null | undefined;
  killed?: boolean | undefined;
  signal?: string | undefined;
}

/** The external process port, copied from CodexCatalogExecFile. Tests fake it. */
export type HostPowerExecFile = (
  file: string,
  args: readonly string[],
  options: ProbeExecOptions,
  callback: (error: HostPowerExecError | null, stdout: string, stderr: string) => void
) => void;

const defaultExecFile: HostPowerExecFile = (file, args, options, callback) => {
  nodeExecFile(file, args, options, (error, stdout, stderr) => callback(error, stdout, stderr));
};

const PMSET_FILE = '/usr/bin/pmset';
const PMSET_ARGS = ['-g', 'batt'] as const;
const POWERSHELL_FILE = 'powershell.exe';
const WINDOWS_BATTERY_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  'Get-CimInstance -ClassName Win32_Battery | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress',
] as const;
const LINUX_POWER_SUPPLY_DIR = '/sys/class/power_supply';

/** A reading for a machine with no battery or a platform with no probe. */
const NO_READING: HostPowerReading = { batteryPercent: null, onAcPower: null };

const AC_POWER_STATUSES = new Set([2, 3, 6, 7, 8, 9, 11]);
const BATTERY_POWER_STATUSES = new Set([1, 4, 5]);
const AC_BATTERY_STATUSES = new Set(['charging', 'full', 'not charging']);

/** Parse an integer percentage 0 to 100; null for missing or invalid input. */
function parsePercent(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const percent = Number(text);
  return percent <= 100 ? percent : null;
}

/** Map a `pmset` power source line to the AC state; null for an unknown source. */
function pmsetSourceToAcPower(source: string | undefined): boolean | null {
  if (source === 'AC Power') return true;
  if (source === 'Battery Power') return false;
  return null;
}

/** Parse `pmset -g batt`: line 1 names the source, line 2 holds the `<n>%` charge. */
function parsePmsetOutput(stdout: string): HostPowerReading {
  const source = /Now drawing from '([^']+)'/.exec(stdout)?.[1];
  return {
    batteryPercent: parsePercent(/(\d{1,3})%/.exec(stdout)?.[1]),
    onAcPower: pmsetSourceToAcPower(source),
  };
}

/** Map a `Win32_Battery.BatteryStatus` code to the AC state; null when unknown. */
function batteryStatusToAcPower(status: unknown): boolean | null {
  const code = Number(status);
  if (AC_POWER_STATUSES.has(code)) return true;
  if (BATTERY_POWER_STATUSES.has(code)) return false;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Parse one `Win32_Battery` CIM result, object or array, from ConvertTo-Json. */
function parseWindowsBatteryOutput(stdout: string): HostPowerReading {
  const text = stdout.trim();
  if (text.length === 0) return NO_READING;
  const parsed: unknown = JSON.parse(text);
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const first = rows.find(isRecord);
  if (!first) return NO_READING;
  return {
    batteryPercent: parsePercent(first.EstimatedChargeRemaining),
    onAcPower: batteryStatusToAcPower(first.BatteryStatus),
  };
}

interface LinuxPowerSupply {
  type: string | null;
  capacity: string | null;
  status: string | null;
  online: string | null;
}

function isBatterySupply(supply: LinuxPowerSupply): boolean {
  return supply.type?.toLowerCase() === 'battery';
}

/** A non-battery supply that publishes an `online` flag is an AC supply. */
function hasAcReading(supply: LinuxPowerSupply): boolean {
  return supply.online !== null && supply.type?.toLowerCase() !== 'battery';
}

/** Derive the AC state from a battery `status` when no AC supply exists. */
function acPowerFromBatteryStatus(status: string | null): boolean | null {
  const value = (status ?? '').toLowerCase();
  if (AC_BATTERY_STATUSES.has(value)) return true;
  if (value === 'discharging') return false;
  return null;
}

/** Derive one reading from the `power_supply` entries. */
function parseLinuxPowerSupplies(supplies: readonly LinuxPowerSupply[]): HostPowerReading {
  const battery = supplies.find(isBatterySupply);
  const acSupplies = supplies.filter(hasAcReading);
  return {
    batteryPercent: battery ? parsePercent(battery.capacity) : null,
    onAcPower: acSupplies.length
      ? acSupplies.some((supply) => supply.online === '1')
      : battery
        ? acPowerFromBatteryStatus(battery.status)
        : null,
  };
}

function runProbeCommand(
  execFile: HostPowerExecFile,
  file: string,
  args: readonly string[]
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, PROBE_EXEC_OPTIONS, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

const MISSING_PATH_CODES: ReadonlySet<unknown> = new Set(['ENOENT', 'ENOTDIR']);

/** True only for a missing path: a real read failure must surface, not read as "no battery". */
function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    MISSING_PATH_CODES.has(error.code)
  );
}

async function readTextOrNull(readTextFile: (path: string) => Promise<string>, path: string) {
  try {
    return (await readTextFile(path)).trim();
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

async function readLinuxSupply(
  readTextFile: (path: string) => Promise<string>,
  name: string
): Promise<LinuxPowerSupply> {
  const dir = `${LINUX_POWER_SUPPLY_DIR}/${name}`;
  const [type, capacity, status, online] = await Promise.all([
    readTextOrNull(readTextFile, `${dir}/type`),
    readTextOrNull(readTextFile, `${dir}/capacity`),
    readTextOrNull(readTextFile, `${dir}/status`),
    readTextOrNull(readTextFile, `${dir}/online`),
  ]);
  return { type, capacity, status, online };
}

async function readLinuxPowerSupply(
  readDirectory: (path: string) => Promise<string[]>,
  readTextFile: (path: string) => Promise<string>
): Promise<HostPowerReading> {
  let names: string[];
  try {
    names = await readDirectory(LINUX_POWER_SUPPLY_DIR);
  } catch (error) {
    if (isMissingPathError(error)) return NO_READING;
    throw error;
  }
  const supplies = await Promise.all(names.map((name) => readLinuxSupply(readTextFile, name)));
  return parseLinuxPowerSupplies(supplies);
}

async function readDarwinPower(execFile: HostPowerExecFile): Promise<HostPowerReading> {
  return parsePmsetOutput(await runProbeCommand(execFile, PMSET_FILE, PMSET_ARGS));
}

async function readWindowsPower(execFile: HostPowerExecFile): Promise<HostPowerReading> {
  return parseWindowsBatteryOutput(
    await runProbeCommand(execFile, POWERSHELL_FILE, WINDOWS_BATTERY_ARGS)
  );
}

function readPlatformPower(
  platform: NodeJS.Platform,
  execFile: HostPowerExecFile,
  readDirectory: (path: string) => Promise<string[]>,
  readTextFile: (path: string) => Promise<string>
): Promise<HostPowerReading> {
  if (platform === 'darwin') return readDarwinPower(execFile);
  if (platform === 'linux') return readLinuxPowerSupply(readDirectory, readTextFile);
  if (platform === 'win32') return readWindowsPower(execFile);
  return Promise.resolve(NO_READING);
}

export interface HostPowerProbeDeps {
  platform?: NodeJS.Platform;
  execFile?: HostPowerExecFile;
  readDirectory?: (path: string) => Promise<string[]>;
  readTextFile?: (path: string) => Promise<string>;
}

const defaultReadDirectory = (path: string): Promise<string[]> => readdir(path);
const defaultReadTextFile = (path: string): Promise<string> => readFile(path, 'utf8');

export function createHostPowerProbe({
  platform = process.platform,
  execFile = defaultExecFile,
  readDirectory = defaultReadDirectory,
  readTextFile = defaultReadTextFile,
}: HostPowerProbeDeps = {}): HostPowerProbePort {
  return {
    read: () => readPlatformPower(platform, execFile, readDirectory, readTextFile),
  };
}
