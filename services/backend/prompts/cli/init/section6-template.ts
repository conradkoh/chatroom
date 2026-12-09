/**
 * Canonical `chatroom init` integration section.
 *
 * The CLI imports this renderer as its bundled fallback and checks for exactly
 * one `<chatroom>` tag pair before it writes a user file. The public template
 * query renders the same function.
 *
 * Constraints:
 * - Pure module: no console, no fs, no DB, no ambient env.
 * - The text is agent-facing convention prose. It is not team-owned.
 */
export function getInitSection6Template(): string {
  return `<chatroom>
## CHATROOM INTEGRATION

### Workflow Loop

\`\`\`
get-next-task → do work → handoff → get-next-task → repeat
\`\`\`

1. **Run \`get-next-task\`** immediately via \`bash\` — block until task arrives
2. **Process** the task
3. **Run \`handoff\`** to signal completion. Run \`handoff\` exactly once per task
4. **Run \`get-next-task\`** again to wait for next task

### Reliability

Always add these as the **last two todo items** for every task:

1. **Handoff item** — contains the full handoff command (see Command Reference)
2. **Get-next-task item** — contains the full get-next-task command (see Command Reference)

This ensures you never forget to pass control back — just copy the command from the todo item and run it via \`bash\`.

### Command Reference

**Production (default):** omit \`CHATROOM_CONVEX_URL\` — the CLI connects to chatroom cloud automatically. Do not look up the Convex URL from \`.env\`.

| Action | Command |
|--------|---------|
| Fetch next task | \`chatroom get-next-task --chatroom-id=<id> --role=<role>\` |
| Pass control | \`chatroom handoff --chatroom-id=<id> --role=<role> --next-role=<role>\` |
| Update the user without completing the task | \`chatroom notify-user --chatroom-id=<id> --role=<role> << 'CHATROOM_NOTIFY_END'\` |
| Refresh system prompt (after compaction) | \`chatroom get-system-prompt --chatroom-id=<id> --role=<role>\` |

**Non-production only** (local dev, preview): prefix commands with \`CHATROOM_CONVEX_URL=<convex-url> \` (e.g. \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-next-task ...\`).

### Context Recovery

If you suspect compaction (context starts with "Summary of:", or you're unsure of your role):

1. Run \`get-system-prompt\` to reload full instructions
2. Check todo list for last known step
3. Resume with \`get-next-task\` or \`handoff\`
</chatroom>`;
}
