/**
 * Run one claimed ephemeral chatroom delete on the host.
 *
 * Order is the invariant: remove the container, remove the copied workspace,
 * then acknowledge. The backend deletes the chatroom, setup and workspace rows
 * only in the acknowledgement, so the row never disappears while the machine
 * still runs.
 *
 * A container that is already gone is a success, not a failure: the host CLI
 * may have removed it, and the acknowledgement must still converge.
 */

import { deleteMachine } from '../application/delete-machine.js';
import type { BaseDeps } from '../deps.js';
import type { ClaimedDelete, DeleteRequestClient } from './delete-request-client.js';
import { FleetCauseError } from '../runtime/errors.js';
import { removeWorkspaceDir } from '../workspace/workspace-copy.js';

/** The longest reason the setup row stores. */
const MAX_REASON_LENGTH = 500;

export interface ExecuteDeleteRequestInput {
  claimed: ClaimedDelete;
  deps: BaseDeps;
  client: DeleteRequestClient;
  warn?: (message: string) => void;
}

/** Turn one host failure into a short reason the nested row can show. */
function failureReason(error: unknown): string {
  const message =
    error instanceof FleetCauseError
      ? error.message
      : error instanceof Error
        ? error.message
        : 'The host could not delete this chatroom.';
  const trimmed = message.trim();
  return (trimmed.length > 0 ? trimmed : 'The host could not delete this chatroom.').slice(
    0,
    MAX_REASON_LENGTH
  );
}

/** Remove the machine, then the copied workspace, then acknowledge. */
// fallow-ignore-next-line complexity
export async function executeDeleteRequest(input: ExecuteDeleteRequestInput): Promise<void> {
  const { claimed, deps, client } = input;
  const warn = input.warn ?? deps.warn;

  try {
    if (claimed.machineId !== undefined) {
      try {
        await deleteMachine(deps, { machineId: claimed.machineId });
      } catch (error) {
        if (!(error instanceof FleetCauseError && error.cause === 'unknown-machine')) throw error;
      }
    }
    await removeWorkspaceDir(claimed.chatroomId, deps.homeDir, deps.convexUrl);
  } catch (error) {
    warn?.(`Delete for ${claimed.chatroomId} failed: ${(error as Error).message}`);
    try {
      await client.fail({ chatroomId: claimed.chatroomId, reason: failureReason(error) });
    } catch (reportError) {
      // The lease expiry converges the row; nothing else to do locally.
      warn?.(
        `Could not report the delete failure for ${claimed.chatroomId}: ${(reportError as Error).message}`
      );
    }
    return;
  }

  try {
    await client.acknowledge({ chatroomId: claimed.chatroomId });
  } catch (error) {
    // Host work is done. The lease expires and another attempt converges.
    warn?.(
      `Could not acknowledge the delete for ${claimed.chatroomId}: ${(error as Error).message}`
    );
  }
}
