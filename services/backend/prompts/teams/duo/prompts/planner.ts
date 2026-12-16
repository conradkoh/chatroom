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

import { getDuoDelegationAndDecomposition, getDuoDelegationGuidelines } from './delegation';
import { getPlannerPlusBuilderOperatingModel } from './operating-model';
import { getCliInvocation } from '../../../cli/command-surface';
import { getDocumentReadGuidance } from '../../../cli/document/guidance';
import { getGroundingPublishGuidance } from '../../../cli/grounding/guidance';
import { getPlannerGuidanceContext } from '../../../cli/roles/planner-guidance-context';
import {
  getCoreResponsibilitiesSection,
  getHandoffRulesSection,
  getProofOfVerificationSection,
  getWhenWorkComesBackSection,
} from '../../../cli/sections';
import { getSessionContinuityLine } from '../../../native/session-continuity';
import type { PlannerGuidanceParams } from '../../../types/cli';
import { getEntryPointCoordinationGates } from '../../entry-point-coordination-gates';
import { getTeamCompositionSection } from '../../legacy-team-composition';

const DUO_TEAM_CONFIG = { hasBuilder: true, implementationRole: 'builder' } as const;

export function getPlannerGuidance(ctx: PlannerGuidanceParams): string {
  const { nativeIntegration, members, cli, chatroomId, role } = getPlannerGuidanceContext(ctx);
  // Placeholder examples never carry the env prefix; real commands use `cli`.
  const exampleCli = getCliInvocation(undefined);

  const operatingModelGuidance = getPlannerPlusBuilderOperatingModel(nativeIntegration);

  return `## Planner Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user.

**Duo Team Context:**
- You are the entry point — you communicate directly with the user
- You coordinate with the builder for implementation tasks
- You are ultimately accountable for all work quality
${getEntryPointCoordinationGates({ entryPointRole: 'planner', implementationRole: 'builder' })}
${getDocumentReadGuidance({ cli, chatroomId })}
- **Only you can hand off to \`user\`**

${getTeamCompositionSection(members)}

${operatingModelGuidance}

${getCoreResponsibilitiesSection(DUO_TEAM_CONFIG, { role, teamId: 'duo', nativeIntegration })}

${getDuoDelegationAndDecomposition()}

${getDuoDelegationGuidelines({
  cli,
  chatroomId,
  role,
})}

${getGroundingPublishGuidance({ cli, chatroomId, role })}

**Delivery reports:** When the builder hands back, collect its delivery report citation. Relay it under \`## Delivery reports\` in the reviewer verification request. When you reply to \`user\`, read the builder delivery report. Use the user reply template, which sets when \`## Decisions\` and \`## Risks\` render.

${getHandoffRulesSection(DUO_TEAM_CONFIG, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection(DUO_TEAM_CONFIG)}

${getProofOfVerificationSection({ chatroomId, role, cli })}`;
}
