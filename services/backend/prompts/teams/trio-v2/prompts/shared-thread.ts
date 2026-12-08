/**
 * Shared thread-knowledge bullet for every Trio v2 role.
 */
import { cliCommand } from '../../../cli/command-surface';
import type { HistoryRetrievalGuidanceParams } from '../../../cli/history-retrieval/guidance';

/** One bullet telling a Trio v2 role to build common knowledge from the thread. */
export function getTrioV2SharedThreadLine(p: HistoryRetrievalGuidanceParams): string {
  const id = p.chatroomId ? `"${p.chatroomId}"` : '"<chatroom-id>"';
  const download = cliCommand(p.cli, 'messages', `download --chatroom-id=${id} --role="${p.role}"`);
  return `- **Shared thread knowledge:** every role can read the whole thread. When a brief references earlier messages, or you need decisions made before this task, run \`${download}\`. That command returns the latest page; add \`--before=<n>\` for earlier pages, or \`--page-id=<id>\` to start from a page named in a message. Read the files at the printed path instead of asking for a restatement.`;
}
