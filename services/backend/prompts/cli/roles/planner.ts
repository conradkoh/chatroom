/**
 * Planner role-specific guidance for agent initialization prompts.
 *
 * The planner is the team coordinator: the single point of contact
 * for the user, responsible for task decomposition, delegation, and
 * ensuring work meets requirements before delivery.
 *
 * This module assembles the full planner prompt from composable section
 * builders in `../sections/` and the fixed leaves selected through `../../teams/registry.ts`.
 * Preset team files use those leaves directly with their hardcoded team config.
 */

import { getSessionContinuityLine } from '../../native/session-continuity';
import {
  ARCHITECTURE_GATE,
  getDuoDelegationAndDecomposition,
  getDuoDelegationGuidelines,
  getPlannerPlusBuilderOperatingModel,
  getPlannerSoloOperatingModel,
  getTeamCompositionSection,
} from '../../teams/registry';
import type { EntryPointImplementation, PlannerGuidanceParams } from '../../types/cli';
import { buildCmdHelper, getCliInvocation, type CmdHelper } from '../command-surface';
import {
  getCoreResponsibilitiesSection,
  getHandoffRulesSection,
  getWhenWorkComesBackSection,
} from '../sections';

/**
 * Self-implementation guidelines for a planner-only roster.
 *
 * The branch stays with the legacy planner: no preset team renders it. Body copied
 * verbatim from the deleted `getSoloImplementationGuidelines`.
 */
function getSoloImplementationGuidelines(cmd: CmdHelper, feedingNote: string): string {
  return `**Implementation Guidelines:**

Break complex features into small, focused slices. For code review guidance, activate the \`code-review\` skill: ${cmd('skill activate code-review')}.

**UI/UX work:** The UI/UX engineer owns the design. Request its markup, classes, and styles, and implement to match them.

**Prompt text:** The prompt engineer owns the wording of agent-facing prompt changes. Apply its proposed text verbatim, then run the snapshot tests its brief names.

- Implement one slice at a time; each slice ≈ one focused review surface.
- Review your own work before moving on; re-validate after rework.
- ${feedingNote}.`;
}

/**
 * Generate planner-specific guidance.
 *
 * Derives team composition from `teamRoles`
 * so that dynamic team state is reflected. Team-specific prompt files that know
 * their composition at compile time use the owning team leaves directly.
 */
// fallow-ignore-next-line complexity
export function getPlannerGuidance(params: PlannerGuidanceParams): string {
  const { convexUrl, teamRoles, chatroomId, role, nativeIntegration } = params;
  // Real commands (with the room id) carry the env prefix; placeholder examples do not.
  const cli = getCliInvocation(convexUrl);
  const exampleCli = getCliInvocation(undefined);

  // teamRoles is configured composition — not live agent presence
  const members = teamRoles;
  const hasBuilder = members.some((r) => r.toLowerCase() === 'builder');
  const teamConfig: EntryPointImplementation = hasBuilder
    ? { hasBuilder: true, implementationRole: 'builder' }
    : { hasBuilder: false };
  // The slicing sentence refers to the architecture gate only when the builder delegation
  // renders it; the gate is defined here only when an architect is configured to clear it.
  const architectureGateAvailable =
    hasBuilder && members.some((r) => r.toLowerCase() === 'architect');
  const guidanceTeamId = members.some((r) => r.toLowerCase() === 'solo') ? 'solo' : 'duo';

  const chatroomIdArg = chatroomId ? `"${chatroomId}"` : '<id>';
  const roleArg = role ? `"${role}"` : '<role>';
  const cmd = buildCmdHelper(cli, chatroomIdArg, roleArg);

  const operatingModel = hasBuilder
    ? getPlannerPlusBuilderOperatingModel(nativeIntegration)
    : getPlannerSoloOperatingModel(nativeIntegration);
  const delegationAndDecomposition = hasBuilder ? getDuoDelegationAndDecomposition() : '';
  const delegationGuidelines = hasBuilder
    ? getDuoDelegationGuidelines({ cli, chatroomId, role, architectureGateAvailable })
    : getSoloImplementationGuidelines(
        cmd,
        'When implementing yourself, tackle one layer at a time — avoid large monolithic changes'
      );

  return `## Planner Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user.${architectureGateAvailable ? `\n\n${ARCHITECTURE_GATE}` : ''}

${getTeamCompositionSection(members)}

${operatingModel}

${getCoreResponsibilitiesSection(teamConfig, { role, teamId: guidanceTeamId, nativeIntegration })}

${delegationAndDecomposition}

${delegationGuidelines}

${getHandoffRulesSection(teamConfig, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection(teamConfig)}`;
}
