/**
 * Shared citation blocks for the `coding-standards-audit` document kind.
 *
 * One heading and two instructions: a role cites its own audit, or relays the
 * audits it received. Every handoff template imports from here so the heading
 * cannot drift.
 */

// fallow-ignore-next-line unused-export
export const CODING_STANDARDS_AUDIT_HEADING = '## Coding standards audit';

/** A role citing the audit it published. */
export function getCodingStandardsAuditCitationBlock(): string {
  return `${CODING_STANDARDS_AUDIT_HEADING}
Cite the applicable \`coding-standards-audit\` document as \`<documentId>@<version>\`, or write exactly \`Not Applicable.\` when this task plans or writes no code.`;
}

/** A role relaying every applicable audit it received. */
export function getCodingStandardsAuditRelayBlock(): string {
  return `${CODING_STANDARDS_AUDIT_HEADING}
Relay each applicable \`coding-standards-audit\` citation as \`<documentId>@<version> — <role> — <what it covers>\`, or write exactly \`Not Applicable.\` when the work produces no code.`;
}
