import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';

/** Returns the concise reply body used by every built-in role when replying to the user. */
export function getUserReplyTemplate(_query?: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): concise reply —
\`\`\`markdown
<write only the concise response the user should see; do not add handoff XML sections, proofs, context evidence, or placeholder text>
\`\`\``;
}
