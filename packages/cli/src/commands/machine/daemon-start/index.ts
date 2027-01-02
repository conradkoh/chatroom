/**
 * Daemon Start Command — entry point.
 *
 * Re-exports the public API for the daemon-start module:
 * - daemonStart: the main entry point
 * - Handler functions and types for testing
 */

import { startDaemon } from '../../../daemon/entry/start-daemon.js';
import type { StartDaemonOptions } from '../../../daemon/entry/start-daemon.js';

// ─── Entry Point ─────────────────────────────────────────────────────────────

/**
 * Start the full registered-machine daemon.
 */
export async function daemonStart(options: StartDaemonOptions): Promise<void> {
  await startDaemon(options);
}

export { daemonStartBackground } from './background.js';

// ─── Re-exports for Testing ─────────────────────────────────────────────────

export type {
  CommandResult,
  StartAgentCommand,
  MachineCommand,
} from '../../../daemon/entry/daemon-types.js';

export type {
  DaemonDeps,
  StartAgentDeps,
  StateRecoveryDeps,
  MachineStateOps,
} from '../../../daemon/entry/daemon-deps.js';
