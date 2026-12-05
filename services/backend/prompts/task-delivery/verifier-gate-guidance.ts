/**
 * Entry-point verifier gate — single source of truth for when a task delivery
 * requires a `verifier` review before the entry point's final handoff to `user`.
 *
 * Prompt policy only: nothing enforces the gate at runtime. The gate applies to
 * every deliverable the task produced (code, docs, review, research, or asset). Only pure conversation with no deliverable is skipped,
 * and the skip is disclosed. The verdict tokens are derived from `VERIFIER_VERDICTS`
 * so they cannot drift from the handoff templates. The rework step adapts to the
 * advertised rework role: a builder or specifier delegates the rework, while a solo
 * entry point reworks its own work.
 */

import {
  getVerifierBookkeepingRule,
  VERIFIER_DELIVERABLE_TYPES,
  VERIFIER_TEST_RULE,
  VERIFIER_VERDICTS,
  getVerifierDeliverableEvidenceList,
} from '../teams/verifier-handoff-templates';
import { isVerifierRole } from '../utils/verifier-role';

/** Maximum verification rounds requested per user message. */
const VERIFIER_MAX_ROUNDS = 2;

const [ACHIEVED, NOT_ACHIEVED, INCONCLUSIVE] = VERIFIER_VERDICTS;

/**
 * Whether the verifier gate applies to this task delivery.
 *
 * True for an entry-point role (planner in duo, solo in solo) whose advertised
 * handoff targets include the `verifier` role, for every deliverable.
 * Deliberately independent of the message sender and of any legacy enhancer
 * state.
 */
export function shouldIncludeVerifierGate(params: {
  isEntryPoint?: boolean | undefined;
  availableHandoffTargets: readonly string[];
}): boolean {
  return params.isEntryPoint === true && params.availableHandoffTargets.some(isVerifierRole);
}

/**
 * Appends the `<verifier-gate>` block to the task-delivery lines.
 *
 * `reworkRole` selects the rework-dependent clauses. A team that advertises a
 * builder or specifier delegates the rework and asks that role for missing
 * evidence; a team without one (solo) acts itself. Only those clauses
 * differ between renderings.
 */
export function appendVerifierGateGuidance(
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
    '<verifier-gate>',
    '## Verifier Gate',
    `**If this task produced a deliverable, get the \`verifier\` review before your final handoff to \`user\`.** A deliverable is anything the user receives or relies on from the work. It includes code or repository changes, documentation, a review, a research or analysis finding, or a generated asset. Code or repository changes are any file edited or commit made for this task, by you or a team member. Pure conversation with no deliverable (a direct answer, a clarification, or a status) needs no review. Skip it, deliver directly, and disclose the skip as \`Verifier review: not required (conversation only)\`. The verifier judges whether the user's last message was achieved and whether the work meets the user's handoff-template expectations. It judges from chatroom logs and any test runs the user requested; it ${VERIFIER_TEST_RULE}. Do not request it on any handoff to a role other than the final handoff to \`user\`.`,
    `1. Send the request with the \`verifier\` template in \`<handoff-templates>\` (round 1). ${getVerifierBookkeepingRule(options.cli)} Name the deliverable type in the request (${VERIFIER_DELIVERABLE_TYPES.join(', ')}), and record each named deliverable's evidence in a message or under \`## Delivery reports\` before the request:\n${getVerifierDeliverableEvidenceList()}\nThen include the user's last message id, the log message ids, and each applicable \`coding-standards-audit\` citation. The log message ids cover every message carrying the claimed work: builder and specialist handoffs, the reviewer report, and the evidence messages above. Also include the Requested test runs (the user's test requests, or \`None requested.\`) and your claimed outcome. Add evidence pointers: the evidence for each deliverable type, quoted from those messages or from the cited delivery reports. Add each audit citation under \`## Coding standards audit\`, or write exactly \`Not Applicable.\` when the work produces no code. Add each delivery report citation under \`## Delivery reports\`, or write exactly \`None.\`.`,
    '**If you deliver without `ACHIEVED`, do not run a `pending after verdict:` step that depends on verified work (the backlog `mark-for-review` example). List each as unresolved / action required.**',
    `2. \`${ACHIEVED}\`: first run any \`pending after verdict:\` step your request listed, and record its result in a message. Then deliver to \`user\` with the concise reply. Add one line: \`Verifier review: ACHIEVED (<verdict message id>)\`. State the round and the verifier request command.`,
    `3. \`${NOT_ACHIEVED}\`: treat "Missing or unmet" as rework${reworkClause}, then request round 2.`,
    `4. \`${INCONCLUSIVE}\`: ${inconclusiveClause}, or deliver with the gaps disclosed.`,
    `5. Maximum ${VERIFIER_MAX_ROUNDS} verification rounds per user message. After round ${VERIFIER_MAX_ROUNDS}, deliver and list unmet items as unresolved/action required.`,
    "6. Ignore a verdict whose user message id is not the user's current last message.",
    '7. If the user or any non-verifier task re-wakes you while a request has no verdict, the verifier is unavailable. Deliver with `Verifier review: UNAVAILABLE (<reason>)`. Add your own requirement-by-requirement self-check. Do not re-request for the same user message.',
    '</verifier-gate>'
  );
}
