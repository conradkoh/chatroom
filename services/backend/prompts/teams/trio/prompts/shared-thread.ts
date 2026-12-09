/**
 * Shared thread-knowledge bullet for every trio role.
 *
 * The trio routes most coordination through the coordinator. Each role must be
 * able to rebuild context from the chatroom thread when a brief references
 * decisions made before its own session started.
 */

import type { HistoryRetrievalGuidanceParams } from '../../../cli/history-retrieval/guidance';
import {
  messagesDownloadCommand,
  messagesSessionsCommand,
} from '../../../utils/proof-of-verification';

/** One bullet telling a trio role to build common knowledge from the thread. */
export function getTrioSharedThreadLine(p: HistoryRetrievalGuidanceParams): string {
  const sessions = messagesSessionsCommand(p);
  const download = messagesDownloadCommand({ ...p, sessionId: '<session-id>' });
  return `- **Shared thread knowledge:** every role can read the whole thread. When a brief references earlier messages, or you need decisions made before this task, run \`${sessions}\` and find the session that holds them. Download it with \`${download}\`. Read the files at the printed path instead of asking for a restatement.`;
}
