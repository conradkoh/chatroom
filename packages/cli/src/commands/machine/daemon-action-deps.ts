/**
 * Shared dependencies for the daemon life-cycle action commands.
 *
 * `start --background`, `restart` and `update` share the status probes, the
 * detached supervisor spawner, the clock, the stop core and the updater. Tests
 * inject fakes for these ports.
 */

import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';

import type { DaemonCommandResult } from '@workspace/shared/domain/daemon-lifecycle';

import type { DaemonOutputFormat, DaemonStatusDeps } from './daemon-status.js';
import { createDefaultDaemonStatusDeps, formatDaemonStatusText } from './daemon-status.js';
import { stopDaemonCore } from './daemon-stop.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import type { CliUpdateResult } from '../update/index.js';
import { runCliUpdate } from '../update/index.js';

export const DETACHED_START_REFUSAL = 'Detached supervised starts are not supported on Windows.';

export type DaemonProcessSpawner = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export type DaemonActionDeps = {
  status: DaemonStatusDeps;
  spawn: DaemonProcessSpawner;
  resolveEntry: () => string | undefined;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  stopDaemon: () => Promise<void>;
  runUpdate: () => Promise<CliUpdateResult>;
  convexUrl: () => string;
  resolvePort: () => number;
  platform: NodeJS.Platform;
};

export function createDefaultDaemonActionDeps(): DaemonActionDeps {
  return {
    status: createDefaultDaemonStatusDeps(),
    spawn: (command, args, options) => spawn(command, [...args], options),
    resolveEntry: () => process.argv[1],
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    stopDaemon: async () => {
      await stopDaemonCore();
    },
    runUpdate: () => runCliUpdate(),
    convexUrl: getConvexUrl,
    resolvePort: resolveLocalWebPort,
    platform: process.platform,
  };
}

/** Print a `DaemonCommandResult` as one JSON line or as status text. */
export function printDaemonCommandResult(
  result: DaemonCommandResult,
  format: DaemonOutputFormat
): void {
  if (format === 'json') {
    console.log(JSON.stringify(result));
    return;
  }
  console.log(formatDaemonStatusText(result.snapshot));
}
