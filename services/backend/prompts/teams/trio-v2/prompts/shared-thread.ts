/**
 * Shared thread-knowledge bullet for every Trio v2 role.
 */
import type { HistoryRetrievalGuidanceParams } from '../../../cli/history-retrieval/guidance';
import {
  messagesDownloadCommand,
  messagesSessionsCommand,
} from '../../../utils/proof-of-verification';

/** One bullet telling a Trio v2 role to build common knowledge from the thread. */
export function getTrioV2SharedThreadLine(p: HistoryRetrievalGuidanceParams): string {
  const sessions = messagesSessionsCommand(p);
  const download = messagesDownloadCommand({ ...p, sessionId: '<session-id>' });
  return `- **Shared thread knowledge:** every role can read the whole thread. When a brief references earlier messages, or you need decisions made before this task, run \`${sessions}\` and find the session that holds them. Download it with \`${download}\`. Read the files at the printed path instead of asking for a restatement.`;
}
