import {
  messagesDownloadCommand,
  messagesSessionsCommand,
} from '../../utils/proof-of-verification';

export interface HistoryRetrievalGuidanceParams {
  chatroomId?: string | undefined;
  role: string;
  cli: string;
}

export function getHistoryRetrievalGuidance(params: HistoryRetrievalGuidanceParams): string {
  const { chatroomId, role, cli } = params;
  const sessionsCmd = messagesSessionsCommand({ chatroomId, role, cli });
  const downloadCmd = messagesDownloadCommand({
    chatroomId,
    role,
    cli,
    sessionId: '<session-id>',
  });
  return `### History Retrieval

**Conversation session:** the chatroom history span for one New Session marker. It starts at the marker, inclusive, and ends just before the next marker. The latest session ends at the chatroom end. The session id is the marker message id. A conversation session is chatroom history; it is not the harness \`session\`.

**New Session marker:** the composer New Session toggle marks one user message as a New Session marker. The marker message id is the session id. \`messages download\` writes \`startsNewSession\` in \`manifest.json\` and \` | new-session\` in the marker file header.

**Reading history:**
- Run \`${sessionsCmd}\` first. It lists conversation sessions with ids, start times, previews and message counts.
- Run \`${downloadCmd}\` to download one whole session. **Always use for history summaries** that span more than the available context.

**Reading a user message:**
- When the delivered \`<task>\` says \`new-session="true"\`, read the session whose id is the task's \`origin-message-id\`. Read earlier messages only when the message cites them.
- When it says \`new-session="false"\`, read the session that contains the message. Download the latest session and find the message id in \`manifest.json\`. If the id is absent, download the previous session named in the list. Repeat.
- If no listed session contains the message and no download was truncated, the message is before the first New Session marker. Read no session. Name the gap in your reply or handoff.
- When \`messages sessions\` reports that no New Session marker exists, name that gap in your reply or handoff.

**Session list window:** the \`messages sessions\` command accepts \`--session-id=<id>\` to centre the list on one session, and \`--before=<n>\` or \`--after=<n>\` to add n earlier or later conversation sessions. \`messages download\` takes no \`--before\` or \`--after\` flag.

**If sources disagree:** \`messages download\` is authoritative for message content.

**Truncation:** if output shows \`truncated=true\`, re-run with the \`--max-messages\` value the hint prints. A truncated session is not complete.

**After download:** Use the **absolute path printed by the CLI** (paths are relative to your working directory, which may not be the repo root). \`manifest.json\` names the session range, the marker and the messages.

\`\`\`bash
${sessionsCmd}
${downloadCmd}
# Then use the path printed in output:
ls "<printed-path>/"
cat "<printed-path>/manifest.json"
rg "pattern" "<printed-path>/"
\`\`\``;
}
