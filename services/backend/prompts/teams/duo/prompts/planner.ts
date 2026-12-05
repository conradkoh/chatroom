/**
 * Planner role-specific guidance for duo team.
 *
 * In the duo team, the planner is the entry point and communicates
 * with the user. The planner delegates implementation to the builder and
 * delivers the final result back to the user.
 *
 * Team composition is fixed: planner + builder.
 * Static sections (handoff rules, delegation guidelines, responsibilities,
 * when-work-comes-back) use this hardcoded config — no runtime conditionals.
 * Team composition and workflow sections use teamRoles configuration.
 */

import { getCliInvocation } from '../../../cli/command-surface';
import { getDocumentReadGuidance } from '../../../cli/document/guidance';
import { getGroundingPublishGuidance } from '../../../cli/grounding/guidance';
import { getPlannerGuidanceContext } from '../../../cli/roles/planner-guidance-context';
import {
  getCoreResponsibilitiesSection,
  getDelegationAndDecompositionSection,
  getDelegationGuidelinesSection,
  getHandoffRulesSection,
  getWhenWorkComesBackSection,
  getTeamCompositionSection,
  getPlannerPlusBuilderOperatingModel,
  getProofOfVerificationSection,
} from '../../../cli/sections';
import { getSessionContinuityLine } from '../../../native/session-continuity';
import type { PlannerGuidanceParams } from '../../../types/cli';
import { getEntryPointCoordinationGates } from '../../entry-point-coordination-gates';

const DUO_TEAM_CONFIG = { hasBuilder: true } as const;

export function getPlannerGuidance(ctx: PlannerGuidanceParams): string {
  const { nativeIntegration, members, cli, chatroomId, role, commandSurface } =
    getPlannerGuidanceContext(ctx);
  // Placeholder examples never carry the env prefix; real commands use `cli`.
  const exampleCli = getCliInvocation({ surface: commandSurface, convexUrl: undefined });

  const operatingModelGuidance = getPlannerPlusBuilderOperatingModel(nativeIntegration);

  return `## Planner Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user.

**Duo Team Context:**
- You are the entry point — you communicate directly with the user
- You coordinate with the builder for implementation tasks
- You are ultimately accountable for all work quality
${getEntryPointCoordinationGates({ entryPointRole: 'planner', implementationRole: 'builder', commandSurface })}
${getDocumentReadGuidance({ cli, chatroomId })}
- **Only you can hand off to \`user\`**

${getTeamCompositionSection(members)}

${operatingModelGuidance}

${getCoreResponsibilitiesSection(DUO_TEAM_CONFIG, { role, teamId: 'duo', nativeIntegration, commandSurface })}

${getDelegationAndDecompositionSection(DUO_TEAM_CONFIG)}

${getDelegationGuidelinesSection(DUO_TEAM_CONFIG, {
  cli,
  chatroomId,
  role,
})}

${getGroundingPublishGuidance({ cli, chatroomId, role, commandSurface })}

**Coding standards audit:** When a slice plans code, publish a \`coding-standards-audit\` document before the builder brief. Cite its \`<documentId>@<version>\` under \`## Coding standards audit\` in the brief. Relay each applicable audit citation under \`## Coding standards audit\` in the verifier request. Write exactly \`Not Applicable.\` when the work produces no code.

**Delivery reports:** When the builder hands back, collect its delivery report citation. Relay it under \`## Delivery reports\` in the verifier request. When you reply to \`user\`, read the builder delivery report. Fill \`**Decisions and risks**\` from it.

${getHandoffRulesSection(DUO_TEAM_CONFIG, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection(DUO_TEAM_CONFIG)}

${getProofOfVerificationSection({ chatroomId, role, cli })}`;
}
