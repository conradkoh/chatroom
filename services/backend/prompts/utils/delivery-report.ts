/**
 * Shared delivery-report vocabulary.
 *
 * One heading, one H1 prefix, and one relay instruction. The specifier short
 * body and the verifier request import the relay block, so the wording cannot
 * drift. Mirrors `coding-standards-audit.ts`.
 */

/** The H1 prefix that every code delivery report starts with. It becomes the document label. */
export const DELIVERY_REPORT_TITLE_PREFIX = '# Delivery report: ';

// fallow-ignore-next-line unused-export
export const DELIVERY_REPORTS_HEADING = '## Delivery reports';

/** A role that relays the delivery reports it received. */
export function getDeliveryReportRelayBlock(): string {
  return `${DELIVERY_REPORTS_HEADING}
Relay each delivery report citation you received as \`<documentId>@<version> — <role> — <what it covers>\`. Write \`None.\` only when you received no report.`;
}
