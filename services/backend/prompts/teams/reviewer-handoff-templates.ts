import {
  getReviewerBookkeepingRule,
  getReviewerDeliverableEvidenceList,
  REVIEWER_DELIVERABLE_TYPES,
  REVIEWER_TEST_RULE,
  REVIEWER_VERDICT_RULE,
  REVIEWER_VERDICTS,
  REVIEWER_VERIFICATION_REQUEST_RULE,
} from './reviewer-verification';
import { getCliInvocation } from '../cli/command-surface';
import { getDocumentBodyIntro, getDocumentPublishGuidance } from '../cli/document/guidance';
// fallow-ignore-file unused-type
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { getDeliveryReportRelayBlock } from '../utils/delivery-report';

/**
 * Optional wording for the entry-point to reviewer request.
 * The default keeps the Trio and duo reviewer requests byte-identical. Use the
 * label only for a team whose work roles have other names, and the
 * self-implemented option for an entry point with no builder.
 */
const [ACHIEVED, NOT_ACHIEVED, INCONCLUSIVE] = REVIEWER_VERDICTS;

export interface ReviewerHandoffWording {
  /**
   * Work-role label that triggers the review, for example `` `prime` or `refine` ``.
   * Omit it to keep the Trio and duo builder wording.
   */
  implementationRoleLabel?: string | undefined;
  /**
   * True when the entry point implements the change itself, as `solo` does.
   * The review trigger then names its own change and its own verification.
   */
  selfImplemented?: boolean | undefined;
}

/** Body for an entry point sending a review or verification request to the reviewer. */
export function getEntryPointToReviewerHandoffTemplate(
  query: HandoffTemplateQuery,
  wording: ReviewerHandoffWording = {}
): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.fromRole;
  // The default path keeps the Trio and duo sentences byte-identical. An explicit
  // label names the requesting team's work roles instead of the builder.
  const reviewTrigger = wording.selfImplemented
    ? 'your change'
    : wording.implementationRoleLabel
      ? `a ${wording.implementationRoleLabel} change`
      : 'a builder slice';
  const verifiedActor = wording.selfImplemented
    ? 'you'
    : (wording.implementationRoleLabel ?? 'the builder');

  return `Instructions (not part of the message): The \`reviewer\` answers two request kinds. Name the kind under \`## Request kind\` as \`review\` or \`verification\`. Send one kind per handoff, and send only the block for the kind you name. The \`reviewer\` returns its report to \`${entryPoint}\`.

### Review request

Pass the review target and the review focus. State the exact commit range, branch, pull request, or file list to inspect. Give the focus areas (for example security, correctness, or test quality), and any known context or constraints. Name the spec the change must satisfy (the user's request, an issue, or a specification document in the repository). Write \`no spec available\` when there is none. Ask the \`reviewer\` for a report only: do not edit files, run builds or tests, or implement fixes.

#### When to request a review

Request a review before delivery for code-producing work:
- ${reviewTrigger} has just completed and is about to be delivered;
- the user asks for a code review;
- a change is large, risky, or touches security-sensitive or shared code.

Skip a review only for an edit of a few lines in one file that ${verifiedActor} already verified with a test or command.

Send this body:

\`\`\`markdown
## Request kind
review

## Review target
<the exact commit range, branch, pull request, or file list to inspect>

## Review focus
<the focus areas, for example security, correctness, or test quality; or \`general review\`>

## Spec
<the user's request, an issue, or a specification document in the repository; or \`no spec available\`>

## Known context
<constraints, prior decisions, and anything the reviewer needs; or \`None.\`>
\`\`\`

### Verification request

The \`reviewer\` judges, from chatroom logs only, whether the user's request was achieved. It ${REVIEWER_TEST_RULE}; list any user-requested tests under Requested test runs. Treat the claimed outcome as a claim, not as evidence. The \`reviewer\` checks every requirement against the logs themselves. List every message id that carries the claimed work under Log message ids, so the \`reviewer\` can read those messages from the logs. ${REVIEWER_VERIFICATION_REQUEST_RULE} A no-file deliverable is a review, a research or analysis finding, a summary, or a direct answer. List each delivery report under \`## Delivery reports\`. The \`reviewer\` reads each report by id. ${getReviewerBookkeepingRule(exampleCli)}

Record the evidence for each deliverable type you name before this request. Record it in a message or under \`## Delivery reports\`. List any message you quote under Log message ids:
${getReviewerDeliverableEvidenceList()}

Send this body:

\`\`\`markdown
## Request kind
verification

## Round
<1 or 2; for 2, cite the round-1 verdict message id>

${getDeliveryReportRelayBlock()}

## Deliverable type
<${REVIEWER_DELIVERABLE_TYPES.join(' | ')}; comma-separated when the work produced more than one>

## User message id
<id of the user's last message: the origin message id of the user task>

## Log message ids
<one per line as \`<message id> — <sender role> — <what it shows>\`: every message that carries the claimed work, in order: builder and specialist handoff messages, the reviewer report, and the evidence messages for each deliverable type; or exactly \`None beyond the user message.\`>

## Requested test runs
<the test commands the user explicitly asked for, one per line, or exactly \`None requested.\`>

## Claimed outcome
<requirement-by-requirement what you believe is complete>

## Evidence pointers
<the evidence for each deliverable type named above, as quoted in the messages listed under Log message ids or under \`## Delivery reports\`>

## Known gaps
<anything incomplete, including each \`pending after verdict: <step>\` line, or exactly \`None.\`>
\`\`\`

Instructions after the body (not part of the message): run the normal handoff command to \`${entryPoint}\` with the complete body above, then stop.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: entryPoint,
  nextRole: 'reviewer',
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the reviewer returning its report or verdict to the entry role. */
export function getReviewerToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.toRole;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'reviewer', kind: 'review' })}

${getDocumentBodyIntro('review')}

Instructions (not part of the message): Send the block for the request kind you were given under \`## Request kind\`, and delete the block for the other kind. Both kinds publish one \`review\` document. Cite it under \`## Document ids\`.

### Review request report

The reviewer is advisory: do not edit files, implement fixes, run builds or tests, or propose architecture rewrites beyond each issue's suggested fix.

What a good review covers:
- Read the actual files and the surrounding code the diff depends on, not summaries.
- Judge the target on three axes: \`standards\`, \`spec\`, and \`defect\`. The \`standards\` axis covers the repository's documented standards and the conventions of the surrounding code. That includes its contributing guide and agent guidance files when present. Cite the standard by file and rule. The \`spec\` axis is the request, issue, or spec the planner named, recorded in \`## Review scope\`. Quote the requirement. The \`defect\` axis is a demonstrable bug or security flaw, cited by reproduction or code path. Tag every issue with its axis.
- Cite the repository-relative \`file:line\` or line range for every issue, and give the evidence (the quoted line or the code path). Suggest a concrete, small fix.
- Calibrate severity. \`blocker\` covers exposure or modification of another user's data, a broken build, or a violated must-have spec requirement. \`major\` covers a real defect or a non-blocking spec miss, including a missing or wrong auth check that exposes no other user's data. The endpoint audit's Reporting rule takes precedence for auth gaps. \`minor\` covers a real but low-impact issue; \`nit\` covers style only. Group the issues by severity with blockers first.
- Append \`(judgement)\` to a heuristic call that is neither a documented-standard breach nor a \`defect\`.
- Quote the named spec's requirement for every \`spec\` issue. If no spec was named or found, write \`no spec available\` in \`## Review scope\`; do not invent one.
- Stay within the stated focus, and do not duplicate issues.
- Name what you did not check under \`## Not reviewed\`.

Audit authentication and authorization for every backend endpoint in review scope, regardless of the stated focus. An endpoint is any exported backend query, mutation, or action, HTTP route, or API handler that the target adds or changes. It also includes any such endpoint the changed code calls or exposes. For each endpoint, check:
- **Authentication:** the endpoint establishes the caller's identity before it reads or writes data, using the shared auth helper the sibling endpoints use. It does not trust a caller-supplied user id, role, or team id as proof of identity.
- **Authorization:** the endpoint checks that the authenticated caller may act on the specific resource the request names before it returns data or changes state. Examples of that resource are chatroom membership, ownership, or role. A login check alone is not sufficient.
- **Coverage:** no code path returns or changes data before its check runs. An internal helper that skips checks may be called only from endpoints that already performed them.
- **Intent:** an endpoint without a check is acceptable only when the code or the spec states why it is public. Otherwise report it.
- **Reporting:** report each missing or wrong check as a \`defect\` axis issue. Use \`blocker\` when it exposes or changes another user's data, and \`major\` otherwise. Cite the endpoint's \`file:line\`; list every in-scope endpoint you did not read under \`## Not reviewed\`.

Use the exact sections below, in this order.

\`\`\`markdown
## Summary
<one to three sentences: overall state of the target; the pass/fail result for each of \`standards\`, \`spec\`, and \`defect\`; and the count of blocker/major issues>

## Review scope
<commits, paths, and PR/branch inspected; the spec source used for the spec axis, or exactly \`no spec available\` when none was named or found; the standards files read; commands run, if any>

## Issues
<numbered list grouped by severity (blocker, major, minor, nit). Each item: severity, axis (\`standards\`, \`spec\`, or \`defect\`), \`file:line\` — summary — evidence — suggested fix. A \`defect\` also carries its reachability path and certainty (\`verified\`, \`inferred\`, or \`unverified premise\`). Append \`(judgement)\` to the summary when the issue is a heuristic call. Write exactly \`None observed.\` if none>

## Not reviewed
<anything out of scope or unreadable; write exactly \`None.\` if none>

## Document ids
- \`<documentId>@<version>\` — \`review\` — <what it governs for the entry point>

## Escalation items
<each item that meets the escalation criteria, as it appears in the document's own question section; or \`None observed.\`>
\`\`\`

### Verification request report

This review is non-binding. It uses chatroom logs, plus the requested test runs listed in the request, if any. It decides every requirement from the evidence those logs and runs actually contain. It also checks the work against the user's expectations (\`## User Expectations\`) and its own coding standards audit (\`## Coding standards conformance\`) under the same logs-only, claim-is-not-evidence rule. It ${REVIEWER_TEST_RULE}. Never accept the claimed outcome as proof. Use the exact sections below, in this order.

\`\`\`markdown
## Verdict
<exactly one of ${REVIEWER_VERDICTS.join(', ')} as the value; ${REVIEWER_VERDICT_RULE}>

## Objective
<user message id, the New Session marker id or \`none\`, any prior user messages used, objective in 1-2 sentences>

## Requirements
<numbered \`R1 — <requirement> — met | unmet | unverified — <evidence ref>\`>

## User Expectations
<numbered \`U1 — <expectation from the user's handoff template that applies to the deliverable type(s) named in the request> — met | unmet | unverified — <evidence ref>\`; exactly \`None applicable.\` when no expectation applies>

## Coding standards conformance
<the audit citation, then its result: \`<documentId>@<version>\` — \`coding-standards-audit\` — met | unmet | unverified — <the requirement ids that are unmet or unverified, or \`None observed.\` when all are met>; or write exactly \`Not Applicable.\` when the request names no \`code\` deliverable>

## Evidence
<bullets: \`<message id or handoff> — "<short quote>" — supports R#\`; for a requested test run, \`<command> — exit <result> — supports R#\`>

## Missing or unmet
<per unmet or unverified requirement or user expectation: what is missing and what evidence would resolve it; exactly \`None.\` if ${ACHIEVED}>

## Scope and limits
<state the test runs the reviewer executed (command and exit result), or "No tests were run; none were requested."; the log range read (first and last message id, and the message count); whether the download was truncated; which Log message ids were found in that range and which were not; each \`pending after verdict\` step the request listed that you accepted under step 4a, named as not checked>

## Document ids
- \`<documentId>@<version>\` — \`review\` — <what it governs for the entry point>

## Escalation items
<each item that meets the escalation criteria, as it appears in the document's own question section; or \`None observed.\`>
\`\`\`

The handoff body — this is the whole message. The substance is in the document:

\`\`\`markdown
## Summary
<for a \`review\` request: the pass/fail result per axis and the blocker/major counts; for a \`verification\` request: the verdict token (\`${ACHIEVED}\`, \`${NOT_ACHIEVED}\`, \`${INCONCLUSIVE}\`) and what the entry point must act on>

## Document ids
- \`<documentId>@<version>\` — \`review\` — <what it governs for the entry point>

## Escalation items
<each item that meets the escalation criteria, as it appears in the document's own question section; or \`None observed.\`>
\`\`\`

Instructions after the body (not part of the message): run the normal handoff command to \`${entryPoint}\` with the adjacent handoff body, then stop.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'reviewer',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
