/**
 * `daemon.reportMachineBackups` command — start one background inventory job and return.
 */

import { getErrorMessage } from '../../../utils/convex-error.js';

export interface MachineBackupInventoryPort {
  serveInventory(input: { requestId: string }): unknown;
}

export interface ReportMachineBackupsDeps {
  /** Resolved per call because the backup service is created on first use. */
  service(): MachineBackupInventoryPort;
  warn?: ((message: string) => void) | undefined;
}

export interface ReportMachineBackupsEvent {
  requestId: string;
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

export function reportMachineBackups(
  deps: ReportMachineBackupsDeps,
  event: ReportMachineBackupsEvent
): void {
  const warn = deps.warn ?? console.warn;
  try {
    // Not awaited: the inbox serializes command work. 'duplicate' means the job already runs.
    deps.service().serveInventory({ requestId: event.requestId });
  } catch (error) {
    warn(
      `[${formatTimestamp()}] ⚠️  Machine backup command failed to start: ${getErrorMessage(error)}`
    );
  }
}
