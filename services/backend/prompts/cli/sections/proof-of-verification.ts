/**
 * "Proof of verification" section for entry-point operating models.
 *
 * Entry-point agents (planner/solo) must verify the user's full request before
 * handing off to `user`, using page-based message commands to recover
 * requirements that may have been lost to compaction.
 */

import { messagesDownloadCommand, messagesPagesCommand } from '../../utils/proof-of-verification';
import type { HistoryRetrievalGuidanceParams } from '../history-retrieval/guidance';

/**
 * Generate the proof-of-verification workflow section for entry-point roles.
 */
export function getProofOfVerificationSection(params: HistoryRetrievalGuidanceParams): string {
  const pagesCmd = messagesPagesCommand(params);
  const downloadCmd = messagesDownloadCommand(params);

  return `**Before handoff to \`user\` (proof of verification):**
1. Run \`${pagesCmd}\` and select the start page of the current context. Download with \`${downloadCmd}\` and add \`--before=<n>\` until the download starts at that page. Re-check that span before you hand off.
2. If the download is truncated, re-run with the \`--max-messages\` value the hint prints
3. Validate the work against all requirements; validate commits and PRs when the task changed files (not just the last slice)
4. Incomplete → continue next phase or rework; **do not** hand off to user
5. Complete → hand off to \`user\` with a concise reply that names the outcome of each requirement. Report the evidence in the message before the handoff`;
}
