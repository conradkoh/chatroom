/**
 * Daemon Start Command — entry point.
 *
 * Re-exports the public API for the daemon-start module:
 * - daemonStart: the main entry point
 * - Handler functions and types for testing
 */

import { isContainerMode } from '../../../daemon/container/credential-file.js';
import { startContainerDaemon } from '../../../daemon/container/start-container-daemon.js';
import { startDaemon } from '../../../daemon/entry/start-daemon.js';
import type { StartDaemonOptions } from '../../../daemon/entry/start-daemon.js';

// ─── Entry Point ─────────────────────────────────────────────────────────────

/**
 * Start the daemon: the reduced container daemon inside an ephemeral machine,
 * or the full host daemon everywhere else.
 */
export async function daemonStart(options: StartDaemonOptions = {}): Promise<void> {
  if (isContainerMode()) {
    await startContainerDaemon();
    return;
  }
  await startDaemon(options);
}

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
