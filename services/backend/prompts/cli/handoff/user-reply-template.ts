import type { HandoffTemplateQuery } from '../handoff-templates/contracts';

/** The optional decisions section heading in every user reply. */
export const USER_REPLY_DECISIONS_HEADING = '## Decisions';

/** The optional risks section heading in every user reply. */
export const USER_REPLY_RISKS_HEADING = '## Risks';

/**
 * Format rules shared by every user reply template.
 * Keep the marker syntax aligned with parseSeverityBullet in the webapp.
 */
export const USER_REPLY_FORMAT_RULES = `Start each bullet with \`[high]\`, \`[medium]\`, or \`[low]\`. Use \`[high]\` when the item blocks the outcome or needs the user to decide now. Use \`[medium]\` when the item needs attention soon. Use \`[low]\` for a minor note. Order each list from highest to lowest severity. Omit a section and its heading when it has no entry. Do not write \`None.\` or an empty heading.`;

/**
 * Returns the conversational reply body used by every built-in role when
 * replying to the user. The reply carries the outcome, two optional sections,
 * and optional report citations.
 */
export function getUserReplyTemplate(_query: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): write a concise reply. Keep the structured detail in the delivery reports and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Apply the \`language\` skill to the reply.

Fill ${USER_REPLY_DECISIONS_HEADING} with the choices and tradeoffs that change what the user receives. Use the specifier report sections Key Technical Decisions, Key Tradeoffs, and Deviations.

Fill ${USER_REPLY_RISKS_HEADING} with the items that need the user to act or decide. Use the specifier report sections Tech Debt Observed, Unresolved Decisions, and Manual steps. Use the builder report sections Anomalies, Blockers / questions, and Notes for review. Use the verifier's Missing or unmet items and each specialist Escalation item.

Use your own decisions and risks when no report records one. Skip a source that does not exist. Take only \`[high]\` and \`[medium]\` tech debt. ${USER_REPLY_FORMAT_RULES} Write the outcome in the opening paragraph.
\`\`\`markdown
<the concise response the user should see: the outcome in plain conversational sentences>

${USER_REPLY_DECISIONS_HEADING}
- [high] <the decision and its effect on what the user receives>

${USER_REPLY_RISKS_HEADING}
- [medium] <the risk and the action the user must take>

<optional: \`Full report: <documentId>@<version>\` for each delivery report, one per line>
\`\`\``;
}
