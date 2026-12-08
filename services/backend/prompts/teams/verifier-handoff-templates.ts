import { cliCommand, getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
// fallow-ignore-file unused-type
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';
import { getCodingStandardsAuditRelayBlock } from '../utils/coding-standards-audit';
import { getDeliveryReportRelayBlock } from '../utils/delivery-report';

/**
 * The single source of truth for verifier verdict tokens.
 *
 * The `ACHIEVED` / `NOT_ACHIEVED` / `INCONCLUSIVE` literals live only here; every
 * template, test, and consumer derives them from this constant so the verdict
 * set cannot drift.
 */
export const VERIFIER_VERDICTS = ['ACHIEVED', 'NOT_ACHIEVED', 'INCONCLUSIVE'] as const;
export type VerifierVerdict = (typeof VERIFIER_VERDICTS)[number];

/**
 * The verifier's single execution exception, shared by the verifier role
 * guidance, both verifier handoff templates, and the planner gate so this
 * behavior has one source: it runs only the tests the user explicitly asked
 * for, and nothing else.
 */
export const VERIFIER_TEST_RULE =
  'runs no test the user did not ask for, and never builds, lints, or edits';

/**
 * When an entry point requests a verifier review. The gate and every request
 * template render this sentence, so the trigger has one source.
 */
export const VERIFIER_REQUEST_RULE =
  'Request the `verifier` review for file changes, and for no-file deliverables only when the user asks for verification.';

/**
 * Deliverable types a verifier request names. Mixed work names several,
 * comma-separated. A task that changes no file is requested only when the user
 * asks for verification.
 */
export const VERIFIER_DELIVERABLE_TYPES = ['code', 'docs', 'review', 'research', 'asset'] as const;
type VerifierDeliverableType = (typeof VERIFIER_DELIVERABLE_TYPES)[number];

/**
 * The evidence the verifier reads for each deliverable type. The entry point
 * records it in a chatroom message before it requests the review. Shared by the
 * gate and the request template so the coordinator sees one list.
 */
const VERIFIER_DELIVERABLE_EVIDENCE: Record<VerifierDeliverableType, string> = {
  code: 'commit hashes; pushed and clean-tree evidence (a push result, or a clean `git status`, quoted in a message or under `## Delivery reports`); the PR URL when a PR was raised; typecheck, lint, and test results quoted in a message or under `## Delivery reports`',
  docs: 'the changed documentation file paths; commit and push evidence when the docs are tracked in the repository; the PR URL when a PR was raised',
  review:
    'the review report message, naming the reviewed target (commit range, PR, or file list) and each finding',
  research:
    'the findings message that answers each research question, with its sources (URLs, file paths, or message ids)',
  asset:
    'the generated asset output paths; the game-asset-designer checklist results with their evidence labels; the asset-in-rig render when the brief required one',
};

/** One bullet per deliverable type, for the gate and the request instructions. */
export function getVerifierDeliverableEvidenceList(): string {
  return VERIFIER_DELIVERABLE_TYPES.map(
    (type) => `- \`${type}\`: ${VERIFIER_DELIVERABLE_EVIDENCE[type]}`
  ).join('\n');
}

/**
 * The entry point's bookkeeping rule. A user-required step that can run before
 * the verdict is finished and recorded in a message before the request. A step
 * that can only follow the verdict is listed under Known gaps, and the verifier
 * does not judge it.
 */
export function getVerifierBookkeepingRule(cli: string): string {
  return `Finish every other user-required step first (for example a push, or a PR the user asked for). Record its command and result in a message listed under Log message ids. Some steps can only follow the verdict. For example, backlog \`${cliCommand(cli, 'backlog', 'mark-for-review')}\` for an attached backlog item goes under Known gaps as \`pending after verdict: <step>\`. The verifier does not count it as unmet or unverified.`;
}

const [ACHIEVED, NOT_ACHIEVED, INCONCLUSIVE] = VERIFIER_VERDICTS;

/** Body for a planner requesting a verdict on whether its claimed outcome was achieved. */
export function getEntryPointToVerifierHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.fromRole;

  return `Instructions (not part of the message): The verifier judges, from chatroom logs only, whether the user's last message was achieved. It ${VERIFIER_TEST_RULE}; list any user-requested tests under Requested test runs. Treat the claimed outcome as a claim, not as evidence. The verifier does not trust it and checks every requirement against the logs themselves. List every message id that carries the claimed work under Log message ids, so the verifier can read those messages from the logs. The verifier is mainly for the coding work. ${VERIFIER_REQUEST_RULE} A no-file deliverable is a review, a research or analysis finding, a summary, or a direct answer. Read each \`coding-standards-audit\` document you cite and check the delivered output against its evidence. A missing, stale, or unverified applicable audit is insufficient evidence for \`${ACHIEVED}\`. A revised audit needs a fresh citation. List each delivery report under \`## Delivery reports\`. The verifier reads each report by id. ${getVerifierBookkeepingRule(exampleCli)}

Record the evidence for each deliverable type you name before this request. Record it in a message or under \`## Delivery reports\`. List any message you quote under Log message ids:
${getVerifierDeliverableEvidenceList()}

The verdict returns to \`${entryPoint}\`.

## Round
<1 or 2; for 2, cite the round-1 verdict message id>

${getCodingStandardsAuditRelayBlock()}

${getDeliveryReportRelayBlock()}

## Deliverable type
<${VERIFIER_DELIVERABLE_TYPES.join(' | ')}; comma-separated when the work produced more than one>

## User message id
<id of the user's last message: the origin message id of the user task, or from the \`[latest]\` row of \`${cliCommand(exampleCli, 'messages', 'pages')}\`>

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

Instructions after the body (not part of the message): run the normal handoff command to \`${entryPoint}\` with the complete body above, then stop.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: entryPoint,
  nextRole: 'verifier',
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the verifier returning its advisory verdict to the entry role. */
export function getVerifierToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.toRole;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'verifier', kind: 'review' })}

${getDocumentBodyIntro('review')}

This review is non-binding. It uses chatroom logs, plus the requested test runs listed in the request, if any. It decides every requirement from the evidence those logs and runs actually contain. It also checks the work against the user's expectations (\`## User Expectations\`) and each cited coding standards audit (\`## Coding standards conformance\`) under the same logs-only, claim-is-not-evidence rule. It ${VERIFIER_TEST_RULE}. Never accept the claimed outcome as proof. Use the exact sections below, in this order.

## Verdict
<exactly one of ${VERIFIER_VERDICTS.join(', ')} as the value; ${ACHIEVED} only if every requirement, user expectation, and applicable coding standards audit is met; ${NOT_ACHIEVED} if any requirement, user expectation, or audit is unmet (logs show it was not done, or contradict it); ${INCONCLUSIVE} if none is unmet but any is unverified (logs are silent, or an audit is missing, stale, or revised)>

## Objective
<user message id, any prior user messages used, objective in 1-2 sentences>

## Requirements
<numbered \`R1 — <requirement> — met | unmet | unverified — <evidence ref>\`>

## User Expectations
<numbered \`U1 — <expectation from the user's handoff template that applies to the deliverable type(s) named in the request> — met | unmet | unverified — <evidence ref>\`; exactly \`None applicable.\` when no expectation applies>

## Coding standards conformance
<one line per applicable audit as \`<documentId>@<version> — <role> — met | unmet | unverified — <evidence ref>\`; for a missing audit, write \`missing — <requirement or role>\`; for a stale citation, write \`stale — <documentId>@<version> — current version <n>\`; for a revised audit, write \`revised — <documentId>@<version> — needs a fresh citation\`; or exactly \`Not Applicable.\` when the request cites no applicable audit>

## Evidence
<bullets: \`<message id or handoff> — "<short quote>" — supports R#\`; for a requested test run, \`<command> — exit <result> — supports R#\`>

## Missing or unmet
<per unmet or unverified requirement or user expectation: what is missing and what evidence would resolve it; exactly \`None.\` if ${ACHIEVED}>

## Scope and limits
<state the test runs the verifier executed (command and exit result), or "No tests were run; none were requested."; the log range read (first and last message id, and the message count); whether the download was truncated; which Log message ids were found in that range and which were not; each \`pending after verdict\` step the request listed that you accepted under step 4a, named as not checked>

${getDocumentHandoffBody({ kind: 'review', summaryPrompt: `the verdict token (\`${ACHIEVED}\`, \`${NOT_ACHIEVED}\`, \`${INCONCLUSIVE}\`) and what the entry point must act on` })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'verifier',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
