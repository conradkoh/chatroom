/**
 * Entry-point reviewer gate — single source of truth for when a task delivery
 * requires a `reviewer` verification before the entry point's final handoff to `user`.
 *
 * Prompt policy only: nothing enforces the gate at runtime. The gate applies to
 * any task that changes a file: code, repository documentation, or a generated
 * asset. A no-file deliverable is verified only when the user asks for
 * verification, and the skip is disclosed. The verdict tokens are derived from `REVIEWER_VERDICTS`
 * so they cannot drift from the handoff templates. The rework step adapts to the
 * advertised rework role: a builder or specifier delegates the rework, while a solo
 * entry point reworks its own work.
 */

import {
  getReviewerBookkeepingRule,
  REVIEWER_DELIVERABLE_TYPES,
  REVIEWER_TEST_RULE,
  REVIEWER_VERDICTS,
  REVIEWER_VERIFICATION_REQUEST_RULE,
  getReviewerDeliverableEvidenceList,
} from '../teams/reviewer-verification';
import { isReviewerRole } from '../utils/reviewer-role';

/** Maximum verification rounds requested per user message. */
const REVIEWER_MAX_ROUNDS = 2;

const [ACHIEVED, NOT_ACHIEVED, INCONCLUSIVE] = REVIEWER_VERDICTS;

/**
 * Whether the reviewer gate applies to this task delivery.
 *
 * True for an entry-point role (planner in duo, solo in solo, coordinator in
 * trio and trio-v2) whose advertised handoff targets include the `reviewer`
 * role. The gate applies to any task that changes a file, and to a
 * user-requested review of a no-file deliverable. Deliberately independent of
 * the message sender and of any legacy enhancer state.
 */
export function shouldIncludeReviewerGate(params: {
  isEntryPoint?: boolean | undefined;
  availableHandoffTargets: readonly string[];
}): boolean {
  return params.isEntryPoint === true && params.availableHandoffTargets.some(isReviewerRole);
}

/**
 * Appends the `<reviewer-gate>` block to the task-delivery lines.
 *
 * `reworkRole` selects the rework-dependent clauses. A team that advertises a
 * builder or specifier delegates the rework and asks that role for missing
 * evidence; a team without one (solo) acts itself. Only those clauses
 * differ between renderings.
 */
export function appendReviewerGateGuidance(
  lines: string[],
  options: {
    reworkRole: string | null;
    /** Example invocation for the bookkeeping command; never carries the env prefix. */
    cli: string;
  }
): void {
  const reworkClause = options.reworkRole
    ? `, delegate to \`${options.reworkRole}\``
    : ' and do it yourself';
  const inconclusiveClause = options.reworkRole
    ? `get the missing evidence from \`${options.reworkRole}\` once`
    : 'gather the missing evidence yourself once';

  lines.push(
    '',
    '<reviewer-gate>',
    '## Reviewer Verification Gate',
    `**${REVIEWER_VERIFICATION_REQUEST_RULE}** A file change is code, repository documentation, or a generated asset, edited by you or a team member. A no-file deliverable is a review, a research or analysis finding, a summary, or a direct answer. When the user does not ask for verification of a no-file deliverable, skip the verification, deliver directly, and disclose the skip as \`Reviewer verification: not required (no file changes)\`. The \`reviewer\` judges whether the user's request was achieved and whether the work meets the user's handoff-template expectations. It judges from chatroom logs and any test runs the user requested; it ${REVIEWER_TEST_RULE}. Do not request it on any handoff to a role other than the final handoff to \`user\`.`,
    `1. Send the request with the \`reviewer\` template in \`<handoff-templates>\` (round 1), with \`## Request kind\` set to \`verification\`. ${getReviewerBookkeepingRule(options.cli)} Name the deliverable type in the request (${REVIEWER_DELIVERABLE_TYPES.join(', ')}), and record each named deliverable's evidence in a message or under \`## Delivery reports\` before the request:\n${getReviewerDeliverableEvidenceList()}\nThen include the user's last message id and the log message ids. The log message ids cover every message carrying the claimed work: builder and specialist handoffs, the reviewer report, and the evidence messages above. Also include the Requested test runs (the user's test requests, or \`None requested.\`) and your claimed outcome. Add evidence pointers: the evidence for each deliverable type, quoted from those messages or from the cited delivery reports. Add each delivery report citation under \`## Delivery reports\`, or write exactly \`None.\`.`,
    '**If you deliver without `ACHIEVED`, do not run a `pending after verdict:` step that depends on verified work (the backlog `mark-for-review` example). List each as unresolved / action required.**',
    `2. \`${ACHIEVED}\`: first run any \`pending after verdict:\` step your request listed, and record its result in a message. Then deliver to \`user\` with the concise reply. Add one line: \`Reviewer verification: ${ACHIEVED} (<verdict message id>)\`. State the round and the reviewer verification command.`,
    `3. \`${NOT_ACHIEVED}\`: treat "Missing or unmet" as rework${reworkClause}, then request round 2.`,
    `4. \`${INCONCLUSIVE}\`: ${inconclusiveClause}, or deliver with the gaps disclosed.`,
    `5. Maximum ${REVIEWER_MAX_ROUNDS} verification rounds per user message. After round ${REVIEWER_MAX_ROUNDS}, deliver and list unmet items as unresolved/action required.`,
    "6. Ignore a verdict whose user message id is not the user's current last message.",
    '7. If the user or a task other than a reviewer verification re-wakes you while a request has no verdict, the reviewer is unavailable. Deliver with `Reviewer verification: UNAVAILABLE (<reason>)`. Add your own requirement-by-requirement self-check. Do not re-request for the same user message.',
    '</reviewer-gate>'
  );
}
