/**
 * Trio v2 coordinator handoff contract.
 *
 * Normal scoped implementation goes to `prime`; existing-change rework goes to
 * `refine`. The coordinator owns the only user reply, because the shared reply
 * names the Trio specifier and builder reports.
 */

import { cliCommand, getCliInvocation } from '../../../cli/command-surface';
import { getDocumentPrecedenceLine } from '../../../cli/document/guidance';
import { handoffCommand } from '../../../cli/handoff/command';
import type {
  BuiltinTeamRoleHandoffContract,
  HandoffTemplateQuery,
} from '../../../cli/handoff-templates/contracts';
import { getFileReferenceGuidanceComment } from '../../../utils/file-reference-guidance';
import { getDelegationBriefIntro } from '../../../utils/handoff-section-guidance';
import { USER_REPLY_DECISIONS_HEADING } from '../../../utils/user-reply-template';
import { getEntryPointToArchitectHandoffTemplate } from '../../architect-handoff-templates';
import { getEntryPointToGameAssetDesignerHandoffTemplate } from '../../game-asset-designer-handoff-templates';
import { getEntryPointToProductManagerHandoffTemplate } from '../../product-manager-handoff-templates';
import { getEntryPointToPromptEngineerHandoffTemplate } from '../../prompt-engineer-handoff-templates';
import { getEntryPointToResearcherHandoffTemplate } from '../../researcher-handoff-templates';
import { getEntryPointToTriageHandoffTemplate } from '../../triage-handoff-templates';
import { getEntryPointToUiuxEngineerHandoffTemplate } from '../../uiux-engineer-handoff-templates';
import { getEntryPointToVerifierHandoffTemplate } from '../../verifier-handoff-templates';

function getCoordinatorArchitectTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToArchitectHandoffTemplate(query, { planPublishing: true });
}

function getCoordinatorPromptEngineerTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToPromptEngineerHandoffTemplate(query);
}

function getCoordinatorProductManagerTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToProductManagerHandoffTemplate(query);
}

function getCoordinatorUiuxEngineerTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToUiuxEngineerHandoffTemplate(query);
}

function getCoordinatorTriageTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToTriageHandoffTemplate(query);
}

function getCoordinatorResearcherTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToResearcherHandoffTemplate(query);
}

function getCoordinatorReviewerTemplate(_query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  return `Pass the review target and the review focus. State the exact commit range, branch, pull request, or file list to inspect. Give the focus areas (for example security, correctness, or test quality), and any known context or constraints. Name the spec the change must satisfy (the user's request, an issue, or a specification document in the repository). Write \`no spec available\` when there is none. Ask the reviewer for a report only: do not edit files, run builds or tests, or implement fixes.

### When to review

Review before delivery for code-producing work:
- a \`prime\` or \`refine\` change has just completed and is about to be delivered;
- the user asks for a code review;
- a change is large, risky, or touches security-sensitive or shared code.

Skip review only for an edit of a few lines in one file that \`prime\` or \`refine\` already verified with a test or command.

After completing the review, the reviewer must return its issue report to \`coordinator\` with the normal handoff command.

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'coordinator',
  nextRole: 'reviewer',
  cli: exampleCli,
})}
\`\`\``;
}

function getCoordinatorGameAssetDesignerTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToGameAssetDesignerHandoffTemplate(query);
}

function getCoordinatorVerifierTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToVerifierHandoffTemplate(query);
}

function getCoordinatorPrimeTemplate(_query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  return `Instructions (not part of the message): Delegate one work package to \`prime\`. A package is a group of requirements one Prime pass can deliver and one Refine pass can rework. Prime reads the grounding, validates the proposed idea, implements the accepted scope, runs the local checks, and hands the change range to \`refine\`. Prime returns to you only when a blocker or an invalid assumption stops it. Clear every required gate first (researcher, triage, architect, uiux-engineer, game-asset-designer). Cite each specialist document as \`<id>@<version>\`; Prime reads it and cannot contact those roles. Do not write file-level code instructions; Prime owns the implementation.

${getDelegationBriefIntro()}

\`\`\`markdown
## Summary
<the user's intent in plain terms and where this package fits in the larger task>

## Goal
<one sentence: the outcome this work package delivers>

## User requirements
<the requirements grouped into THIS package, quoted or paraphrased, each with its source message id>

## Documents
<one line per document the package depends on: \`<documentId>@<version>\` — <kind> — <ownerRole> — <what it governs in this package>; a plan is \`<planId>#Pn\` — plan — architect — the phases this package carries; or \`None — the user's message is the source.\`>
${getDocumentPrecedenceLine(exampleCli)}
${getFileReferenceGuidanceComment()}

## Scope
- In scope: <surfaces and behaviors>
- Out of scope: <later packages, surfaces, and behaviors Prime must not touch>

## Behaviour changes and pinned tests
<for each existing behaviour this package changes: the behaviour, the test that asserts the old one, and the document and requirement id (\`<documentId>@<version>\`, or \`R<n>\`) that authorises the change; or \`None — no existing behaviour changes.\`>

## Plan phases
<planId>#Pn, … — omit this section entirely when the task has no plan

## Prior deliveries
<earlier packages in this task: message ids, what landed, and open items; or \`Nothing yet.\`>

## Acceptance criteria
- <verifiable outcome; include at least one end-to-end check>

## Delivery expectations
<commit, branch, push, and PR expectations from the user; or \`None stated.\`>

## History pointers
<message ids or a \`--page-id\` Prime must download (page ids come from \`${cliCommand(exampleCli, 'messages', 'pages')}\`); or \`None.\`>
\`\`\``;
}

function getCoordinatorRefineTemplate(_query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  return `Instructions (not part of the message): Send existing-change rework to \`refine\`. Use this route for verifier findings, reviewer findings, and a user request to improve delivered work. Give the existing change range and the findings to fix. Do not ask for new scope: new scoped implementation goes to \`prime\`. Refine reworks in the Project Stability Pyramid order and returns to you free-form.

\`\`\`markdown
## Summary
<the user's intent and why this change needs rework>

## Change range
<commit hashes, branch, PR URL, file paths, or message ids that name the existing change>

## Findings to fix
<each verifier, reviewer, or user finding with its source message id, file, and line where known>

## In scope
- <what Refine must rework>

## Out of scope
- <new features, new scope, and surfaces Refine must not touch>

## Documents
<one line per document the rework depends on: \`<documentId>@<version>\` — <kind> — <ownerRole> — <what it governs>; or \`None — the user's message is the source.\`>
${getDocumentPrecedenceLine(exampleCli)}

## Acceptance criteria
- <verifiable outcome for the rework; include the Pyramid layers that apply>

## Verification
<the local checks Refine must run; or \`Run the checks the change range already names.\`>

## History pointers
<message ids or a \`--page-id\` Refine must download; or \`None.\`>
\`\`\``;
}

function getTrioV2UserReplyTemplate(_query: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): concise reply. Keep the detail in the Prime and Refine messages and cite them. Do not paste report sections, handoff XML, proofs, or placeholder text. Fill ${USER_REPLY_DECISIONS_HEADING} from these sources. Use the Prime handoff: what changed and the verification it ran. Use the Refine return: the Pyramid layers it reworked and any open point. Use the verifier's Missing or unmet items and each specialist Escalation item. Use your own decisions when no message records one. Skip a source that does not exist. Write only the concise response the user should see in the opening paragraph.
\`\`\`markdown
<the concise response the user should see: the outcome in plain conversational sentences>

${USER_REPLY_DECISIONS_HEADING}
- <one line per important decision or risk the user must know; write exactly \`None.\` when there are none>

<optional: cite each Prime or Refine message id for the full detail, one per line>
\`\`\``;
}

export const trioV2CoordinatorHandoffContract = {
  role: 'coordinator',
  receivesFrom: [
    'user',
    'prime',
    'refine',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'researcher',
    'reviewer',
    'game-asset-designer',
    'verifier',
  ],
  returnsTo: [
    'user',
    'prime',
    'refine',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'researcher',
    'reviewer',
    'game-asset-designer',
    'verifier',
  ],
  outboundTemplates: {
    user: getTrioV2UserReplyTemplate,
    prime: getCoordinatorPrimeTemplate,
    refine: getCoordinatorRefineTemplate,
    architect: getCoordinatorArchitectTemplate,
    'prompt-engineer': getCoordinatorPromptEngineerTemplate,
    'product-manager': getCoordinatorProductManagerTemplate,
    'uiux-engineer': getCoordinatorUiuxEngineerTemplate,
    triage: getCoordinatorTriageTemplate,
    researcher: getCoordinatorResearcherTemplate,
    reviewer: getCoordinatorReviewerTemplate,
    'game-asset-designer': getCoordinatorGameAssetDesignerTemplate,
    verifier: getCoordinatorVerifierTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio-v2', 'coordinator'>;
