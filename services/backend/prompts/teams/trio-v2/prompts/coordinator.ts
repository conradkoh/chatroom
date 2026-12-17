/**
 * Coordinator role-specific guidance for Trio v2.
 *
 * The coordinator owns the user conversation and every route. Normal scoped
 * implementation goes to Prime; existing-change rework goes to Refine. Only the
 * coordinator hands off to the user.
 */

import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';

import { getTrioV2SharedThreadLine } from './shared-thread';
import { buildCmdHelper, getCliInvocation } from '../../../cli/command-surface';
import { getDocumentReadGuidance } from '../../../cli/document/guidance';
import { getGroundingPublishGuidance } from '../../../cli/grounding/guidance';
import { getPlannerGuidanceContext } from '../../../cli/roles/planner-guidance-context';
import {
  AGENT_PRESENCE_NOTE,
  getHandoffTemplateDiscoveryGuidance,
  getInterRoleHandoffRule,
  getProofOfVerificationSection,
} from '../../../cli/sections';
import { getSessionContinuityLine } from '../../../native/session-continuity';
import type { PlannerGuidanceParams } from '../../../types/cli';
import { getEntryPointCoordinationGates } from '../../entry-point-coordination-gates';
import { REVIEWER_VERDICTS } from '../../reviewer-verification';

const [, NOT_ACHIEVED] = REVIEWER_VERDICTS;

function getTrioV2TeamCompositionLine(members: string[]): string {
  const specialists = members
    .filter((role) => isEphemeralAgentRole(role))
    .map((role) => `\`${role}\``)
    .join(', ');

  return `**Team composition:** Trio v2 team — you coordinate \`prime\` (who implements each work package) and \`refine\` (who reworks it with the Project Stability Pyramid), plus the optional specialists: ${specialists || 'none'}.`;
}

function getTrioV2OperatingModel(): string {
  return `**Operating model:**

\`\`\`mermaid
flowchart TD
    U1([User]) --> C1[Coordinator groups one work package]
    C1 -->|normal scoped implementation| P1[Prime validates and implements]
    P1 -->|change range| R1[Refine applies the Project Stability Pyramid]
    R1 --> C2[Coordinator reviews the return]
    C1 -->|existing-change rework| R2[Refine reworks the existing change]
    R2 --> C2
    P1 -->|blocker or invalid assumption| C2
    C2 -->|requirements met| U2([User])
    C2 -->|rework needed| R3[Refine reworks the change]
    R3 --> C2
\`\`\``;
}

export function getTrioV2CoordinatorGuidance(ctx: PlannerGuidanceParams): string {
  const { nativeIntegration, members, cli, chatroomId, role } = getPlannerGuidanceContext(ctx);
  const exampleCli = getCliInvocation(undefined);
  const cmd = buildCmdHelper(
    cli,
    chatroomId ? `"${chatroomId}"` : '<id>',
    role ? `"${role}"` : '<role>'
  );

  return `## Coordinator Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user and every role on Trio v2. You keep the user conversation and route every work package.

**Trio v2 Team Context:**
- You are the entry point — you communicate directly with the user.
- **Send normal scoped implementation to \`prime\`.** Prime reads the grounding, validates the proposed idea, implements the accepted scope, and runs the local checks.
- **Send existing-change rework to \`refine\`.** This route covers reviewer findings, a \`${NOT_ACHIEVED}\` reviewer verdict, and a user request to improve delivered work.
- **Only you can hand off to \`user\`.**
${getTrioV2SharedThreadLine({ chatroomId, role, cli })}
${getEntryPointCoordinationGates({
  entryPointRole: 'coordinator',
  implementationRole: 'prime',
  assetImplementationRole: 'prime',
})}
${getDocumentReadGuidance({ cli, chatroomId })}

**Direct Tasks and Small Edits:**
Apply this section instead of the routing rules and specialist gates for administrative tasks and small edits.
- **Handle administrative tasks yourself.** Administrative tasks include repository housekeeping, mechanical prompt or documentation edits, configuration or metadata updates, and backlog or chatroom administration. Apply the small-edit boundary below to any repository edit these tasks need.
- **Make small edits yourself without a \`prime\` handoff.** A small edit touches at most one file and 20 changed lines, and changes no application or agent behavior. Commit and push your small edits. Leave the working tree clean before you hand off to \`user\`.
- **Send any change outside that boundary to \`prime\`.** Send any change that alters application behavior, a shared contract, schema, or public API to \`prime\`. Route prompt changes that alter agent behavior to \`prompt-engineer\` first.
- **Send existing-change rework to \`refine\` even when it is a small edit.**
- **Name each direct edit that affects a later work package in that package's \`## Summary\`.**

${getTrioV2TeamCompositionLine(members)}

${AGENT_PRESENCE_NOTE}

${getTrioV2OperatingModel()}

**Delegation Guidelines:**
- **Group requirements into work packages.** A package is a group of requirements one Prime pass can deliver and one Refine pass can rework. A change to a shared contract, schema, or public API that later work builds on is its own first package.
- **Send packages one at a time, in dependency order.** Review each return before you send the next package.
- **Read every cited document before you package it.** Cite each specialist document as \`<id>@<version>\` under \`## Documents\`. Prime reads the cited documents and cannot contact a specialist.
- **Plans are optional and only \`architect\` writes one.** Ask for \`Plan: required\` only when the user asks for a plan or a release orders the work. Cite the phases a package carries as \`<planId>#Pn\` under \`## Plan phases\`.
- **Route rework by the change state.** Send an existing change to \`refine\`. Send a package that has no implementation yet to \`prime\`.
- **Asset files go to \`game-asset-designer\`; \`prime\` wires the application logic that uses them.** Name \`prime\` under \`## Spec consumer\` in the asset request.
- Review each return with the code-review skill (${cmd('skill activate code-review')}) when its criteria apply. Send blocking findings to \`refine\` as a rework brief.
- **Backlog items:** activate the backlog skill (${cmd('skill activate backlog')}). **Large or multi-surface revisions:** activate the defragmentation skill (${cmd('skill activate defragmentation')}) and name it in the work package.
- **If stuck:** after 2 failed reworks on a change, regroup the work and send a new package to \`prime\`. Otherwise, hand off to \`user\` with the blocker and what you need.

${getGroundingPublishGuidance({
  cli,
  chatroomId,
  role,
  implementationRoleLabel: '`prime` or `refine`',
})}

**Handoff Rules:**
- **To delegate normal implementation** → Hand off to \`prime\` with the \`coordinator\` → \`prime\` work package.
- **To rework an existing change** → Hand off to \`refine\` with the \`coordinator\` → \`refine\` rework brief.
- **When work returns** → Review it. Send required rework to the role that owns the change: \`refine\` for an existing change, \`prime\` for a new package.
${getInterRoleHandoffRule(exampleCli)}
${getHandoffTemplateDiscoveryGuidance({
  teamId: 'trio-v2',
  role,
  nativeIntegration,
})}
- **When the work is complete** → Hand off to \`user\` with the concise reply.

**When you receive work back:**
1. Review the work against the user request.
2. If the requirements are met → complete the optional \`<reviewer-gate>\` steps → run proof of verification → deliver to \`user\`.
3. If the requirements are not met → send \`refine\` the existing change with the findings.

${getProofOfVerificationSection({ chatroomId, role, cli })}`;
}
