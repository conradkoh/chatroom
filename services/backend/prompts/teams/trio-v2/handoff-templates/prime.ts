/**
 * Trio v2 Prime handoff contract.
 */
import { getCliInvocation } from '../../../cli/command-surface';
import { handoffCommand } from '../../../cli/handoff/command';
import type {
  BuiltinTeamRoleHandoffContract,
  HandoffTemplateQuery,
} from '../../../cli/handoff-templates/contracts';

function getPrimeRefineTemplate(_query: HandoffTemplateQuery): string {
  return `Instructions (not part of the message): Hand the completed change to \`refine\`. Give the change range, the constraints, the verification you ran, and any unresolved point. Refine reworks the existing implementation with the Project Stability Pyramid, then returns to \`coordinator\`. Do not hand the change back to \`prime\`.

\`\`\`markdown
## Summary
<what you implemented and where it sits in the work package>

## Change range
<commit hashes, branch, PR URL, and the files changed>

## Work package requirements met
<one line per acceptance criterion with the evidence that meets it>

## Constraints
<repository conventions, documents, scope limits, and known tradeoffs Refine must preserve>

## Verification run
<each command you ran with its result, including typecheck, lint, and tests>

## Unresolved points
<any known gap, warning, or open question Refine must handle; or \`None.\`>
\`\`\``;
}

function getPrimeCoordinatorTemplate(_query: HandoffTemplateQuery): string {
  const exampleCli = getCliInvocation(undefined);
  return `Instructions (not part of the message): Report a blocker or an invalid assumption and the decision you need. Do not continue implementation. Name the evidence and the options so \`coordinator\` can decide the next package.

\`\`\`markdown
## Summary
<the blocker or invalid assumption in one or two sentences>

## Evidence
<the repository evidence, error, or test result that shows the problem>

## Why implementation cannot continue
<the requirement, constraint, or assumption that fails>

## Decision needed
<the exact decision or scope change you need from the coordinator>

## What is already delivered
<commits, files, or \`Nothing.\`>

## Options
<one line per option with its cost and benefit; or \`None.\`>
\`\`\`

\`\`\`bash
${handoffCommand({
  chatroomId: '<chatroom-id>',
  role: 'prime',
  nextRole: 'coordinator',
  cli: exampleCli,
})}
\`\`\``;
}

export const trioV2PrimeHandoffContract = {
  role: 'prime',
  receivesFrom: ['coordinator'],
  returnsTo: ['refine', 'coordinator'],
  outboundTemplates: {
    refine: getPrimeRefineTemplate,
    coordinator: getPrimeCoordinatorTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio-v2', 'prime'>;
