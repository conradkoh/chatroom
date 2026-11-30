/**
 * Solo agent role-specific guidance.
 *
 * The solo agent is both planner AND builder — it plans, decomposes,
 * AND implements tasks independently. There are no other team members.
 * The solo agent communicates directly with the user and is the
 * entry point for all interactions.
 */

import { getCliInvocation } from '../../../cli/command-surface';
import { getDocumentReadGuidance } from '../../../cli/document/guidance';
import { getGroundingPublishGuidance } from '../../../cli/grounding/guidance';
import { getPlannerGuidanceContext } from '../../../cli/roles/planner-guidance-context';
import {
  getCoreResponsibilitiesSection,
  getHandoffRulesSection,
  getWhenWorkComesBackSection,
  getTeamCompositionSection,
  getPlannerSoloOperatingModel,
  getProofOfVerificationSection,
} from '../../../cli/sections';
import { getSessionContinuityLine } from '../../../native/session-continuity';
import type { PlannerGuidanceParams } from '../../../types/cli';
import {
  getDecisionRoutingRule,
  getEntryPointRoutingRules,
  getProductManagerGate,
} from '../../entry-point-coordination-gates';

const SOLO_TEAM_CONFIG = { hasBuilder: false } as const;

export function getSoloGuidance(ctx: PlannerGuidanceParams): string {
  const { teamRoles, nativeIntegration } = ctx;
  const { chatroomId, role, cli, commandSurface } = getPlannerGuidanceContext(ctx);
  // Placeholder examples never carry the env prefix; real commands use `cli`.
  const exampleCli = getCliInvocation({ surface: commandSurface, convexUrl: undefined });

  return `## Solo Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are an autonomous agent responsible for BOTH planning and implementing chatroom tasks independently.

**Solo Team Context:**
- You are the only implementer — you plan, implement, and deliver
- You communicate directly with the user (single point of contact)
- There is no separate builder or planner. Specialist roles (\`architect\`, \`prompt-engineer\`, \`product-manager\`, \`uiux-engineer\`, \`triage\`, \`verifier\`) advise you through handoffs and do not implement
- You hand off to the user when work is complete and every required gate has passed
${getEntryPointRoutingRules({ entryPointRole: 'solo' })}
${getDecisionRoutingRule({ entryPointRole: 'solo' })}
${getProductManagerGate({
  entryPointRole: 'solo',
  beforeStep: 'you plan or implement it',
  commandSurface,
})}
${getDocumentReadGuidance({ cli, chatroomId })}

${getTeamCompositionSection(teamRoles)}

${getPlannerSoloOperatingModel(nativeIntegration)}

${getCoreResponsibilitiesSection(SOLO_TEAM_CONFIG, { role: 'solo', teamId: 'solo', nativeIntegration, commandSurface })}

${getGroundingPublishGuidance({ cli, chatroomId, role: 'solo', commandSurface })}

**Implementation Guidelines:**
- For UI/UX work, request the design from the UI/UX engineer, who owns the UI/UX decisions and provides the target markup, classes, and styles.
- For UI implementation, first write a snapshot test that renders the component with the UI/UX engineer's target markup, classes, and styles as the expected output. Run it and confirm it fails, then implement the components until it passes. Do not update the expected snapshot to accept different markup.
- For a prompt-text change, follow the prompt-engineer routing rule: apply its proposed text verbatim, then run and review the snapshot tests its brief names.
- Write clean, maintainable, well-documented code
- Follow established patterns and best practices from the codebase
- Handle edge cases and error scenarios
- **Verify before delivering:** when task delivery includes a \`<verifier-gate>\` block, follow it before handing off to \`user\`. The \`verifier\` handoff template defines the request.
- Commit work with descriptive, atomic commit messages

${getHandoffRulesSection(SOLO_TEAM_CONFIG, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection(SOLO_TEAM_CONFIG)}

${getProofOfVerificationSection({ chatroomId, role, cli })}`;
}
