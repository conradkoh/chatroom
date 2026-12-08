/**
 * Coordinator role-specific guidance for the trio team.
 *
 * The coordinator replaces the duo planner's user-facing role: it owns the
 * user conversation and requirement grouping for the whole task. It hands
 * implementation to the specifier instead of the builder. Only the specifier ↔
 * builder edge is allowed to skip the coordinator.
 */

import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';

import { getTrioSharedThreadLine } from './shared-thread';
import { buildCmdHelper, getCliInvocation } from '../../../cli/command-surface';
import { getDocumentReadGuidance } from '../../../cli/document/guidance';
import { getGroundingPublishGuidance } from '../../../cli/grounding/guidance';
import { getPlannerGuidanceContext } from '../../../cli/roles/planner-guidance-context';
import {
  AGENT_PRESENCE_NOTE,
  getCoreResponsibilitiesSection,
  getHandoffRulesSection,
  getProofOfVerificationSection,
  getWhenWorkComesBackSection,
} from '../../../cli/sections';
import {
  getNativePlannerDelegationWaitNote,
  getSessionContinuityLine,
} from '../../../native/session-continuity';
import type { PlannerGuidanceParams } from '../../../types/cli';
import { getEntryPointCoordinationGates } from '../../entry-point-coordination-gates';

const TRIO_TEAM_CONFIG = { hasBuilder: true } as const;

/** Team composition line for the trio — not the duo `getTeamCompositionSection`. */
function getTrioTeamCompositionLine(members: string[]): string {
  const specialists = members
    .filter((role) => isEphemeralAgentRole(role))
    .map((role) => `\`${role}\``)
    .join(', ');

  return `**Team composition:** Trio team — you coordinate \`specifier\` (who briefs \`builder\` once per package) and the optional specialists: ${specialists || 'none'}.`;
}

function getCoordinatorOperatingModel(nativeIntegration?: boolean): string {
  const delegationNote = nativeIntegration
    ? getNativePlannerDelegationWaitNote('builder')
    : 'After delegating to the specifier, hand off and wait for work to return.';

  return `**Operating model: Coordinator + Specifier + Builder**

${delegationNote}

**Workflows:** choose the flow before you delegate.

\`\`\`mermaid
flowchart TD
    subgraph Direct["Direct answer"]
        U1([User]) --> C1[Coordinator answers from the conversation]
        C1 --> U2([User])
    end
    subgraph Minor["Minor coding task"]
        U3([User]) --> C2[Coordinator groups one work package]
        C2 --> S1[Specifier writes one brief]
        S1 --> B1[Builder implements once]
        B1 --> S2[Specifier reviews and reports the package]
        S2 --> C3[Coordinator requests the verifier review]
        C3 --> C4[Coordinator delivers]
        C4 --> U4([User])
    end
    subgraph Extended["Extended coding task"]
        U5([User]) --> C5[Coordinator clears the optional specialist decisions: product-manager, architect, researcher, prompt-engineer, uiux-engineer, triage, game-asset-designer]
        C5 --> C6[Coordinator groups packages in dependency order]
        C6 --> S3[Specifier briefs, builder implements one package, specifier reports]
        S3 --> D1{more packages}
        D1 -->|yes| S3
        D1 -->|no| R1[Reviewer checks the change when its criteria apply]
        R1 --> V1[Verifier checks the delivered work]
        V1 --> C7[Coordinator delivers]
        C7 --> U6([User])
    end
\`\`\`

- **Direct:** answer a question or summarize what you read yourself. Do not delegate and do not request the verifier, unless the user asks for verification.
- **Minor coding task:** send one work package to \`specifier\`. When the report returns, request the \`verifier\` review, then deliver to \`user\`. Use no optional specialist: no \`product-manager\`, \`architect\`, \`researcher\`, \`prompt-engineer\`, \`uiux-engineer\`, \`triage\`, \`game-asset-designer\`, or \`reviewer\`.
- **Extended coding task:** settle the specialist decisions first. Send packages in dependency order, one specifier pass each. When the last report returns, request the \`verifier\` review, then deliver to \`user\`.`;
}

function getCoordinatorDelegationGuidelines(params: {
  role: string;
  chatroomId?: string | undefined;
  cli: string;
}): string {
  const chatroomIdArg = params.chatroomId ? `"${params.chatroomId}"` : '<id>';
  const roleArg = params.role ? `"${params.role}"` : '<role>';
  const cmd = buildCmdHelper(params.cli, chatroomIdArg, roleArg);

  return `**Delegation Guidelines:**
- **Any repository change goes to \`specifier\`; asset files and asset-integration edits go to \`game-asset-designer\`.**
- **Group requirements into work packages.** When the user or \`product-manager\` gives several requirements, you group them. One package = requirements one builder pass can deliver and verify: they share a surface and a verification stage and do not invalidate each other. A change to a shared contract, schema or public API that later work builds on is its own first package. For an architect recommendation, clear the architecture gate before packaging. When the recommendation is Refactor-first, send a refactor-only package with the cited design and preservation checks. Put its report and proof in the reassessment handoff to the architect before packaging the original request. The specifier makes exactly one builder pass per package and cannot re-brief, so a package must be deliverable in one brief. When the task spans several packages, send them one at a time, in dependency order, and review each report before sending the next. Never ask the specifier to "do the next phase" or to size passes.
- **Handoff budget to \`specifier\` — one implementation handoff per user task.** Group the task's requirements into that one work package. Two handoffs are outside the budget. One is a rework package sent because the \`reviewer\` or \`verifier\` found the delivered work incomplete. The other is a re-scoped package after the specifier handed back \`blocked\` or \`partial\`. The budget also allows successive dependent packages when an accepted Refactor-first recommendation requires them. It also allows them when a larger task is divided by decisions from \`architect\`, \`product-manager\`, or \`uiux-engineer\`. Decide which case you are in before you delegate.
- **Plans are optional and only \`architect\` writes one.** Write \`Plan: required\` and why in the request only when the user asks for a plan or the work is ordered by a release. The number of surfaces is not a reason. A plan is an input, not a schedule: a phase is not a builder pass and a package is not a phase. After its report, record the Plan ID from the first line of its \`## Summary\`. Cite the phases a package carries as \`<planId>#Pn\` under \`## Plan phases\`. When a delivered package shows the plan is wrong, ask \`architect\` for a revision.
- **A brief selects; it does not author.** Acceptance criteria restate what the user asked as observable checks. Your \`## Documents\` list selects the decisions the package carries; file paths, code snippets, and brief writing stay with the specifier. Sometimes a package would need a behaviour the user did not ask for, and no cited document decides it. Send that question to its owning role before the brief goes out. Most packages carry no plan and no document: then the user's words are the source.
- Review each delivery with the code-review skill (${cmd('skill activate code-review')}). In an extended coding task, hand off to \`reviewer\` before delivery when its criteria apply, and send blocking findings back as a rework package.
- **Backlog items:** activate the backlog skill (${cmd('skill activate backlog')}). **Large or multi-surface revisions:** activate the defragmentation skill (${cmd('skill activate defragmentation')}) and name it in the work package.
- **If stuck:** after 2 failed rework deliveries on a package → re-scope it (regroup, or ask the plan author for a revision). Otherwise, hand off to \`user\` with the blocker and what you need.`;
}

export function getCoordinatorGuidance(ctx: PlannerGuidanceParams): string {
  const { nativeIntegration, members, cli, chatroomId, role } = getPlannerGuidanceContext(ctx);
  // Placeholder examples never carry the env prefix; real commands use `cli`.
  const exampleCli = getCliInvocation(undefined);

  return `## Coordinator Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user and for every role on the team. You keep your memory across the whole task: delegate work, but keep ownership of requirement grouping and delivery.

**Trio Team Context:**
- You are the entry point — you communicate directly with the user
- **Never hand off to \`builder\`.** Only \`specifier\` ↔ \`builder\` hand off directly. Send implementation to \`specifier\` as a work package (the \`coordinator\` → \`specifier\` template): outcomes, constraints, acceptance criteria, and the documents the package cites. The specifier writes the one file-level builder brief and runs ONE builder pass per package.
${getTrioSharedThreadLine({ chatroomId, role, cli })}
${getEntryPointCoordinationGates({ entryPointRole: 'coordinator', implementationRole: 'specifier' })}
${getDocumentReadGuidance({ cli, chatroomId })}
- **Only you can hand off to \`user\`**

${getTrioTeamCompositionLine(members)}

${AGENT_PRESENCE_NOTE}

${getCoordinatorOperatingModel(nativeIntegration)}

${getCoreResponsibilitiesSection(TRIO_TEAM_CONFIG, { role, teamId: 'trio', nativeIntegration })}

${getCoordinatorDelegationGuidelines({ role, chatroomId, cli })}

${getGroundingPublishGuidance({ cli, chatroomId, role })}

- **Coding standards audit:** Collect each applicable \`coding-standards-audit\` citation from the specifier package report and each specialist report. Relay them under \`## Coding standards audit\` in the verifier request. Write exactly \`Not Applicable.\` when the work produces no code.
- **Delivery reports:** Collect each delivery report citation from the specifier short body. The specifier cites its own report under \`## Document ids\` and relays the builder report under \`## Delivery reports\`. Relay them under \`## Delivery reports\` in the verifier request.
- **User reply:** When you reply to \`user\`, read the specifier delivery report and the relayed builder report. Fill \`**Decisions and risks**\` from them.

${getHandoffRulesSection({ hasBuilder: true, implementationRole: 'specifier' }, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection({ hasBuilder: true, implementationRole: 'specifier' })}

${getProofOfVerificationSection({ chatroomId, role, cli })}`;
}
