/**
 * `daemon.uploadMachineBackup` command — start one background upload job and return.
 */

import { getErrorMessage } from '../../../utils/convex-error.js';

export interface MachineBackupUploadPort {
  serveUpload(input: { requestId: string; filename: string }): unknown;
}

export interface UploadMachineBackupDeps {
  /** Resolved per call because the backup service is created on first use. */
  service(): MachineBackupUploadPort;
  warn?: ((message: string) => void) | undefined;
}

export interface UploadMachineBackupEvent {
  requestId: string;
  filename: string;
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

export function uploadMachineBackup(
  deps: UploadMachineBackupDeps,
  event: UploadMachineBackupEvent
): void {
  const warn = deps.warn ?? console.warn;
  try {
    // Same contract as the inventory handler: start and return; the job reports its own outcome.
    deps.service().serveUpload({ requestId: event.requestId, filename: event.filename });
  } catch (error) {
    warn(
      `[${formatTimestamp()}] ⚠️  Machine backup command failed to start: ${getErrorMessage(error)}`
    );
  }
}
