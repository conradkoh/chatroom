/**
 * Canonical coding standards audit skeleton.
 *
 * One template body for the verifier's per-round audit: the verification
 * request and the logged evidence. The live document is evidence only;
 * authority stays with the user request and the existing product documents.
 */

/** Returns the fill-in audit body the document renderer prints for the kind. */
export function renderCodingStandardsAuditTemplate(): string {
  return `# Coding standards audit: <title>

This audit is evidence only. The user request and the existing product requirements, plans, and designs hold authority.

## Scope and assumptions
<!-- REQUIRED. State the work this audit covers and the source that asks for it. State each assumption that changes the evidence. -->
- <work covered> — <source: user request, plan phase, or work package>
- <assumption that changes the evidence>

## Requirements and evidence
<!-- REQUIRED. List one requirement or acceptance criterion per line. Give the evidence that shows it is met. -->
- <requirement or acceptance criterion> — <file and line, test name, or command result>

## Verification actually run
<!-- REQUIRED. List each check with its command and the log message or requested test run that reports the result. List each check that did not run with its reason. -->
- <check> — <command> — <result, with the log message or requested test run that reports it>
- <check not run> — <reason>

## Decisions and tradeoffs
<!-- REQUIRED. Name each decision that shapes the code. State what it costs and what it buys. -->
- <decision> — <cost and benefit>

## Deviations
<!-- REQUIRED. Name each departure from the source plan, design, or package and its reason, or write exactly "Not Applicable." with no explanation. -->
- <departure> — <reason>

## Tech debt
<!-- REQUIRED. List each shortcut, gap, or cleanup you leave with its severity and owning role, or write exactly "Not Applicable." with no explanation. -->
- <shortcut, gap, or cleanup> — <severity> — <owning role>

## Unverified
<!-- REQUIRED. List each claim this audit does not prove and the evidence that would prove it, or write exactly "Not Applicable." with no explanation. -->
- <claim> — <evidence that would prove it>`;
}
