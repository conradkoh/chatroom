import { messagesDownloadCommand, messagesPagesCommand } from '../../utils/proof-of-verification';

export interface HistoryRetrievalGuidanceParams {
  chatroomId?: string | undefined;
  role: string;
  cli: string;
}

export function getHistoryRetrievalGuidance(params: HistoryRetrievalGuidanceParams): string {
  const { chatroomId, role, cli } = params;
  const pagesCmd = messagesPagesCommand({ chatroomId, role, cli });
  const latestCmd = messagesDownloadCommand({ chatroomId, role, cli });
  const earlierCmd = messagesDownloadCommand({ chatroomId, role, cli, before: 1 });
  const selectedCmd = messagesDownloadCommand({
    chatroomId,
    role,
    cli,
    pageId: '<page-id>',
    after: 1,
  });
  return `### History Retrieval

**Pages:** a page is one user message and everything after it, up to the next user message. Its id is that user message's id.

**New Session marker:** the composer New Session toggle marks one user message as a New Session marker. \`messages pages\` shows \`[new-session]\` on its page. \`messages download\` records \`startsNewSession: true\` in \`manifest.json\` and \` | new-session\` in the linear header. The marker changes only the messages you read; it does not change the harness \`session\`.

**Current context:** the span from the most recent New Session marker at or before the user's message, through that message and the later work. When there is no marker, the current context starts at the chatroom start. The latest page alone is not the whole request.

**Reading a user message:**
- When the delivered \`<task>\` says \`new-session="false"\`, read the current context before you respond.
- When it says \`new-session="true"\`, start at that message and read earlier messages only when the message cites them.
- When a tool cannot return the whole span, read as far back as it returns, then name the boundary you reached.

**When to use which source:**
- \`${pagesCmd}\` — list recent pages with ids, start times and previews. Use it to find an earlier request.
- \`${latestCmd}\` — download the latest page to disk. **Always use for history summaries** that span more than the available context.

**If sources disagree:** \`messages download\` is authoritative for message content.

**Navigating pages:** \`--before=<n>\` adds n earlier pages and \`--after=<n>\` adds n later pages. \`--page-id=<id>\` starts from a page you picked in the \`messages pages\` output (default: latest; a \`[new-session]\` row starts the current context). Example: \`${selectedCmd}\` adds the page after it.

**Truncation:** if output shows \`truncated=true\`, re-run with the \`--max-messages\` value the hint prints.

**After download:** Use the **absolute path printed by the CLI** (paths are relative to your working directory, which may not be the repo root).

\`\`\`bash
${pagesCmd}
${latestCmd}
${earlierCmd}
# Then use the path printed in output:
ls "<printed-path>/"
cat "<printed-path>/manifest.json"
rg "pattern" "<printed-path>/"
\`\`\``;
}
