/**
 * Workspace refresh step shared by `daemon.gitRefresh` and the git local actions.
 * A refresh failure is logged and never fails the command.
 */

import { getErrorMessage } from '../../../utils/convex-error.js';

export type WorkspaceRefreshReason = 'command' | 'local-action';

export interface WorkspaceRefreshPort {
  refresh(workingDir: string, reason: WorkspaceRefreshReason): Promise<unknown>;
}

export interface RefreshWorkspaceDeps {
  workspace: WorkspaceRefreshPort;
  warn?: ((message: string) => void) | undefined;
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

export async function refreshWorkspace(
  deps: RefreshWorkspaceDeps,
  workingDir: string,
  reason: WorkspaceRefreshReason
): Promise<void> {
  try {
    await deps.workspace.refresh(workingDir, reason);
  } catch (error) {
    (deps.warn ?? console.warn)(
      `[${formatTimestamp()}] ⚠️  Workspace refresh failed for ${workingDir}: ${getErrorMessage(error)}`
    );
  }
}
