import type { HandoffTemplateQuery } from '../handoff-templates/contracts';

/** The optional decisions section heading in every user reply. */
export const USER_REPLY_DECISIONS_HEADING = '## Decisions';

/** The optional risks section heading in every user reply. */
export const USER_REPLY_RISKS_HEADING = '## Risks';

/**
 * Format rules shared by every user reply template.
 * Keep the marker syntax aligned with parseSeverityBullet in the webapp.
 */
export const USER_REPLY_FORMAT_RULES = `Start each bullet with \`[high]\`, \`[medium]\`, or \`[low]\`. Use \`[high]\` when the item blocks the outcome or needs the user to decide now. Use \`[medium]\` when the item needs attention soon. Use \`[low]\` for a minor note. Order each list from highest to lowest severity. Write a section only when at least one entry meets that section's condition. Omit a section and its heading when it has no entry. Do not write the same item in both sections. Do not write \`None.\` or an empty heading.`;

/** The condition that opens the decisions section in every user reply. */
export const USER_REPLY_DECISIONS_RULE = `Write ${USER_REPLY_DECISIONS_HEADING} only when an open decision needs the user to choose now at high severity. Include only a decision that still changes what the user receives. Start every item with \`[high]\`. Exclude a settled decision, an informational tradeoff, and a \`[medium]\` or \`[low]\` item. State a lower-severity open decision in the outcome paragraph.`;

/** The condition that opens the risks section in every user reply. */
export const USER_REPLY_RISKS_RULE = `Write ${USER_REPLY_RISKS_HEADING} only when the chatroom-task changed repository code, tests, configuration, or agent prompt text. Treat a changed file, a commit hash, or a pull request as that evidence. An answer, a review, a documentation-only change, or a chatroom document does not qualify. Summarize only the risks the user may not know. Examples are a behavior change beyond the request, an untested path, a manual step, and remaining debt. Do not repeat the outcome paragraph. Do not include an item that needs the user to decide now. State a risk outside an implementation pass in the outcome paragraph.`;

/**
 * Returns the conversational reply body used by every built-in role when
 * replying to the user. The reply carries the outcome, two optional sections,
 * and optional report citations.
 */
export function getUserReplyTemplate(_query: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): write a concise reply. Keep the structured detail in the delivery reports and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Apply the \`language\` skill to the reply.

${USER_REPLY_DECISIONS_RULE}

${USER_REPLY_RISKS_RULE}

Read the specifier report decisions sections: Key Technical Decisions, Key Tradeoffs, and Unresolved Decisions. Read the specifier report risk sections: Not delivered, Deviations from the work package, Tech Debt Observed, and Manual steps. Read the builder report sections Anomalies, Blockers / questions, and Notes for review. Read the verifier's Missing or unmet items and each specialist Escalation item.

Use your own item when no source records one and the item meets the section condition. Skip a source that does not exist. Take only \`[high]\` and \`[medium]\` tech debt. ${USER_REPLY_FORMAT_RULES} Write the outcome in the opening paragraph.
\`\`\`markdown
<the concise response the user should see: the outcome in plain conversational sentences>

<only when a high open decision remains>
${USER_REPLY_DECISIONS_HEADING}
- [high] <the open decision, and what the user's choice changes>

<only after an implementation pass>
${USER_REPLY_RISKS_HEADING}
- [medium] <the risk the user may not know, and what it affects>

<optional: \`Full report: <documentId>@<version>\` for each delivery report, one per line>
\`\`\``;
}
