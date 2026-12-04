/**
 * Context-gaining guidance for agents joining mid-conversation.
 *
 * When agents start in a new window/session, they need to understand
 * the conversation history and code changes to provide continuity.
 *
 * Note: Available actions are now provided separately via get-next-task
 * task delivery flow, not in the context-gaining prompt.
 */

import { getTokenActivityInProgressNote } from './token-activity-note';
import { cliCommand, getCliInvocation } from '../../cli/command-surface';
import { getCompactionRecoveryNote } from '../../cli/get-next-task/reminder';
import type { ContextGainingParams } from '../../types/cli';

/**
 * Get context-gaining guidance for agents joining a conversation.
 * Provides basic context commands without available actions.
 * Available actions are provided when tasks are delivered via get-next-task.
 */
export function getContextGainingGuidance(params: ContextGainingParams): string {
  const { chatroomId, role, convexUrl, commandSurface, agentType } = params;
  const cli = getCliInvocation({ surface: commandSurface, convexUrl });
  const typeValue = agentType && agentType !== 'unset' ? agentType : '<remote|custom>';

  return `## Getting Started

### Workflow Loop

\`\`\`mermaid
flowchart LR
    A([Start]) --> B[register-agent]
    B --> C[get-next-task\nchatroom task delivery]
    C --> D[Do Work]
    D --> E[handoff]
    E --> C
\`\`\`

### Task delivery and activity

When \`get-next-task\` delivers a chatroom task, the **full task content is included in the output**. ${getTokenActivityInProgressNote()}

⚠️ Completing a **chatroom task** does NOT end your **session**. After every handoff, you must run \`get-next-task\` again to continue the session.

### Context Recovery (after compaction/summarization)

${getCompactionRecoveryNote({ cli, chatroomId, role })}

Agents on the \`get-next-task\` loop do not support in-session compaction. After context is lost, run \`get-next-task\` again to rejoin the chatroom.

### Register Agent
Register your agent type before starting work.

\`\`\`bash
${cliCommand(cli, 'register-agent', `--chatroom-id="${chatroomId}" --role="${role}" --type=${typeValue}`)}
\`\`\`

### Get Next Task
Listen for incoming tasks assigned to your role. A foreground \`get-next-task\` blocks until the user or team message is ready, then resolves with that message as a chatroom task. Treat the message content as the source of truth for what to do.

\`\`\`bash
${cliCommand(cli, 'get-next-task', `--chatroom-id="${chatroomId}" --role="${role}"`)}
\`\`\`

**This loop never ends.** A session processes many chatroom tasks. Each handoff completes one chatroom task — \`get-next-task\` continues the session. Do not stop or exit after a handoff.
`;
}
