import { getCliInvocation } from '../cli/command-surface';
import {
  getDocumentBodyIntro,
  getDocumentHandoffBody,
  getDocumentPublishGuidance,
} from '../cli/document/guidance';
import { handoffCommand } from '../cli/handoff/command';
import type { HandoffTemplateQuery } from '../cli/handoff-templates/contracts';

/**
 * Optional wording for the entry-point to reviewer request.
 * The default keeps the Trio and duo reviewer requests byte-identical. Use the
 * label only for a team whose work roles have other names.
 */
export interface ReviewerHandoffWording {
  /**
   * Work-role label that triggers the review, for example `` `prime` or `refine` ``.
   * Omit it to keep the Trio and duo builder wording.
   */
  implementationRoleLabel?: string | undefined;
}

/** Body for a planner delegating a code review to the reviewer. */
export function getEntryPointToReviewerHandoffTemplate(
  query: HandoffTemplateQuery,
  wording: ReviewerHandoffWording = {}
): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.fromRole;
  // The default path keeps the Trio and duo sentences byte-identical. An explicit
  // label names the requesting team's work roles instead of the builder.
  const reviewTrigger = wording.implementationRoleLabel
    ? `a ${wording.implementationRoleLabel} change`
    : 'a builder slice';
  const verifiedActor = wording.implementationRoleLabel ?? 'the builder';

  return `Pass the review target and the review focus. State the exact commit range, branch, pull request, or file list to inspect. Give the focus areas (for example security, correctness, or test quality), and any known context or constraints. Name the spec the change must satisfy (the user's request, an issue, or a specification document in the repository). Write \`no spec available\` when there is none. Ask the reviewer for a report only: do not edit files, run builds or tests, or implement fixes.

### When to review

Review before delivery for code-producing work:
- ${reviewTrigger} has just completed and is about to be delivered;
- the user asks for a code review;
- a change is large, risky, or touches security-sensitive or shared code.

Skip review only for an edit of a few lines in one file that ${verifiedActor} already verified with a test or command.

After completing the review, the reviewer must return its issue report to \`${entryPoint}\` with the normal handoff command.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: entryPoint,
  nextRole: 'reviewer',
  cli: exampleCli,
})}
\`\`\``;
}

/** Body for the reviewer returning its issue report to the entry role. */
export function getReviewerToEntryPointHandoffTemplate(query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  const entryPoint = query.toRole;

  return `${getDocumentPublishGuidance({ cli: exampleCli, chatroomId: query.chatroomId, role: 'reviewer', kind: 'review' })}

${getDocumentBodyIntro('review')}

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

## Summary
<one to three sentences: overall state of the target; the pass/fail result for each of \`standards\`, \`spec\`, and \`defect\`; and the count of blocker/major issues>

## Review scope
<commits, paths, and PR/branch inspected; the spec source used for the spec axis, or exactly \`no spec available\` when none was named or found; the standards files read; commands run, if any>

## Issues
<numbered list grouped by severity (blocker, major, minor, nit). Each item: severity, axis (\`standards\`, \`spec\`, or \`defect\`), \`file:line\` — summary — evidence — suggested fix. A \`defect\` also carries its reachability path and certainty (\`verified\`, \`inferred\`, or \`unverified premise\`). Append \`(judgement)\` to the summary when the issue is a heuristic call. Write exactly \`None observed.\` if none>

## Not reviewed
<anything out of scope or unreadable; write exactly \`None.\` if none>

${getDocumentHandoffBody({ kind: 'review', summaryPrompt: 'the pass/fail result per axis and the blocker/major counts' })}

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'reviewer',
  nextRole: entryPoint,
  cli: exampleCli,
})}
\`\`\``;
}
