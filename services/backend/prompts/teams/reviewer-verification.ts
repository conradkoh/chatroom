import { cliCommand } from '../cli/command-surface';

/**
 * The single source of truth for reviewer verdict tokens.
 *
 * The `ACHIEVED` / `NOT_ACHIEVED` / `INCONCLUSIVE` literals live only here; every
 * template, test, and consumer derives them from this constant so the verdict
 * set cannot drift.
 */
export const REVIEWER_VERDICTS = ['ACHIEVED', 'NOT_ACHIEVED', 'INCONCLUSIVE'] as const;
export type ReviewerVerdict = (typeof REVIEWER_VERDICTS)[number];

/**
 * The reviewer's single execution exception, shared by the reviewer role
 * guidance, both reviewer handoff templates, and the entry-point gate so this
 * behavior has one source: it runs only the tests the user explicitly asked
 * for, and nothing else.
 */
export const REVIEWER_TEST_RULE =
  'runs no test the user did not ask for, and never builds, lints, or edits';

/**
 * When an entry point requests a reviewer verification. The gate and every
 * request template render this sentence, so the trigger has one source.
 */
export const REVIEWER_VERIFICATION_REQUEST_RULE =
  'Request a `reviewer` verification for file changes. Request a no-file verification only when the user asks for verification.';

/**
 * Deliverable types a reviewer verification request names. Mixed work names
 * several, comma-separated. A task that changes no file is requested only when
 * the user asks for verification.
 */
export const REVIEWER_DELIVERABLE_TYPES = ['code', 'docs', 'review', 'research', 'asset'] as const;
type ReviewerDeliverableType = (typeof REVIEWER_DELIVERABLE_TYPES)[number];

/**
 * The evidence the reviewer reads for each deliverable type. The entry point
 * records it in a chatroom message before it requests the verification. Shared by
 * the gate and the request template so the entry point sees one list.
 */
const REVIEWER_DELIVERABLE_EVIDENCE: Record<ReviewerDeliverableType, string> = {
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
export function getReviewerDeliverableEvidenceList(): string {
  return REVIEWER_DELIVERABLE_TYPES.map(
    (type) => `- \`${type}\`: ${REVIEWER_DELIVERABLE_EVIDENCE[type]}`
  ).join('\n');
}

/**
 * The entry point's bookkeeping rule. A user-required step that can run before
 * the verdict is finished and recorded in a message before the request. A step
 * that can only follow the verdict is listed under Known gaps, and the reviewer
 * does not judge it.
 */
export function getReviewerBookkeepingRule(cli: string): string {
  return `Finish every other user-required step first (for example a push, or a PR the user asked for). Record its command and result in a message listed under Log message ids. Some steps can only follow the verdict. For example, backlog \`${cliCommand(cli, 'backlog', 'mark-for-review')}\` for an attached backlog item goes under Known gaps as \`pending after verdict: <step>\`. The reviewer does not count it as unmet or unverified.`;
}

const [ACHIEVED, NOT_ACHIEVED, INCONCLUSIVE] = REVIEWER_VERDICTS;

/**
 * The verdict decision rule. The reviewer role guidance and the verdict
 * template render the same sentence, so the criteria cannot drift. The
 * coding standards line is the reviewer's own audit conformance result.
 */
export const REVIEWER_VERDICT_RULE = `${ACHIEVED} only if every requirement, every user expectation, and every applicable coding standards line is met; ${NOT_ACHIEVED} if any of them is unmet (a log shows the work was not done, or contradicts it); ${INCONCLUSIVE} if none is unmet but any is unverified (the logs are silent)`;
