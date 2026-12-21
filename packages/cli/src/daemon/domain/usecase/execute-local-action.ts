/**
 * `daemon.localAction` command — run one local action and refresh the workspace after
 * a successful git action.
 */

import { refreshWorkspace, type RefreshWorkspaceDeps } from './refresh-workspace.js';
import type { ClaimedLocalAction } from '../entities/claimed-machine-command.js';

export type LocalActionOutcome = { success: true } | { success: false; error: string };

export interface LocalActionPort {
  execute(
    action: ClaimedLocalAction,
    workingDir: string,
    options: { chatroomId?: string | undefined }
  ): Promise<LocalActionOutcome>;
}

export interface ExecuteLocalActionDeps extends RefreshWorkspaceDeps {
  localAction: LocalActionPort;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
}

export interface LocalActionEvent {
  action: ClaimedLocalAction;
  workingDir: string;
  chatroomId?: string | undefined;
}

/** Git actions that change the working tree, so the workspace monitor must refresh. */
const GIT_PUSH_ACTIONS: ReadonlySet<string> = new Set([
  'git-pull',
  'git-push',
  'git-sync',
  'git-discard-all',
]);

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

// fallow-ignore-next-line complexity
export async function executeLocalAction(
  deps: ExecuteLocalActionDeps,
  event: LocalActionEvent
): Promise<void> {
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  log(`[${formatTimestamp()}] 🖥️  Local action: ${event.action} → ${event.workingDir}`);
  const result = await deps.localAction.execute(event.action, event.workingDir, {
    chatroomId: event.chatroomId,
  });
  if (!result.success) {
    warn(`[${formatTimestamp()}] ⚠️  Local action failed: ${result.error}`);
  } else if (GIT_PUSH_ACTIONS.has(event.action)) {
    await refreshWorkspace(deps, event.workingDir, 'local-action');
  }
}
