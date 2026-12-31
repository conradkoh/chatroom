/**
 * `daemon.localAction` command — run one local action and refresh the workspace after
 * a successful git action.
 */

import { refreshWorkspace, type RefreshWorkspaceDeps } from './refresh-workspace.js';
import { formatTimestamp } from '../../../utils/format-timestamp.js';
import type { ClaimedLocalAction } from '../entities/claimed-machine-command.js';

export type LocalActionOutcome = { success: true } | { success: false; error: string };

/**
 * One local action to run, keyed by `action`.
 *
 * Only `reveal-in-finder` carries a `filePath`, and only `open-daemon-logs`
 * may carry a `chatroomId`. Invalid combinations fail to compile.
 */
export type LocalActionRequest =
  | { action: 'reveal-in-finder'; workingDir: string; filePath: string }
  | { action: 'open-daemon-logs'; workingDir: string; chatroomId?: string | undefined }
  | {
      action: Exclude<ClaimedLocalAction, 'reveal-in-finder' | 'open-daemon-logs'>;
      workingDir: string;
    };

export interface LocalActionPort {
  execute(request: LocalActionRequest): Promise<LocalActionOutcome>;
}

export interface ExecuteLocalActionDeps extends RefreshWorkspaceDeps {
  localAction: LocalActionPort;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
}

/** The local action the machine command handler asks the use case to run. */
export type LocalActionEvent = LocalActionRequest;

/** Git actions that change the working tree, so the workspace monitor must refresh. */
const GIT_PUSH_ACTIONS: ReadonlySet<string> = new Set([
  'git-pull',
  'git-push',
  'git-sync',
  'git-discard-all',
]);

// fallow-ignore-next-line complexity
export async function executeLocalAction(
  deps: ExecuteLocalActionDeps,
  event: LocalActionEvent
): Promise<void> {
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  log(`[${formatTimestamp()}] 🖥️  Local action: ${event.action} → ${event.workingDir}`);
  const result = await deps.localAction.execute(event);
  if (!result.success) {
    warn(`[${formatTimestamp()}] ⚠️  Local action failed: ${result.error}`);
  } else if (GIT_PUSH_ACTIONS.has(event.action)) {
    await refreshWorkspace(deps, event.workingDir, 'local-action');
  }
}
