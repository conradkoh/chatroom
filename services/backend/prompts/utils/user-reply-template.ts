import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';

/** The heading every user reply carries for important decisions and risks. */
// fallow-ignore-next-line unused-export
export const USER_REPLY_DECISIONS_HEADING = '**Decisions and risks**';

/**
 * Returns the conversational reply body used by every built-in role when
 * replying to the user. The structure stays in the delivery reports; the reply
 * carries the outcome, the decisions and risks, and optional report citations.
 */
export function getUserReplyTemplate(_query: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): concise reply. Keep the structured detail in the delivery reports and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Fill ${USER_REPLY_DECISIONS_HEADING} from these sources. Use the specifier report sections: Key Technical Decisions, Key Tradeoffs, Deviations, Tech Debt Observed, Unresolved Decisions, and Manual steps. Take only \`[high]\` and \`[medium]\` tech debt. Use the builder report sections: Anomalies, Blockers / questions, and Notes for review. Use the verifier's Missing or unmet items and each specialist Escalation item. Use your own decisions when no report records one. Skip a section that does not exist. Write only the concise response the user should see in the opening paragraph.
\`\`\`markdown
<the concise response the user should see: the outcome in plain conversational sentences>

${USER_REPLY_DECISIONS_HEADING}
- <one line per important decision or risk the user must know; write exactly \`None.\` when there are none>

<optional: \`Full report: <documentId>@<version>\` for each delivery report, one per line>
\`\`\``;
}
