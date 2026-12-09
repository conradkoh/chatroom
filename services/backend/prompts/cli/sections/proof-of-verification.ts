/**
 * "Proof of verification" section for entry-point operating models.
 *
 * Entry-point agents (planner/solo) must verify the user's full request before
 * handing off to `user`, using conversation-session message commands to recover
 * requirements that may have been lost to compaction.
 */

import {
  messagesDownloadCommand,
  messagesSessionsCommand,
} from '../../utils/proof-of-verification';
import type { HistoryRetrievalGuidanceParams } from '../history-retrieval/guidance';

/**
 * Generate the proof-of-verification workflow section for entry-point roles.
 */
export function getProofOfVerificationSection(params: HistoryRetrievalGuidanceParams): string {
  const sessionsCmd = messagesSessionsCommand(params);
  const downloadCmd = messagesDownloadCommand({ ...params, sessionId: '<session-id>' });

  return `**Before handoff to \`user\` (proof of verification):**
1. Run \`${sessionsCmd}\` and find the session that holds the user's request. Download it with \`${downloadCmd}\`. Re-check the whole session before you hand off.
2. If the download is truncated, re-run with the \`--max-messages\` value the hint prints
3. Validate the work against all requirements; validate commits and PRs when the task changed files (not just the last slice)
4. Incomplete → continue next phase or rework; **do not** hand off to user
5. Complete → hand off to \`user\` with a concise reply that names the outcome of each requirement. Report the evidence in the message before the handoff`;
}
