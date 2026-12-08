/**
 * Planner role-specific guidance for agent initialization prompts.
 *
 * The planner is the team coordinator: the single point of contact
 * for the user, responsible for task decomposition, delegation, and
 * ensuring work meets requirements before delivery.
 *
 * This module assembles the full planner prompt from composable section
 * builders (see ../sections/). Team-specific prompt files compose those
 * section builders directly with their hardcoded team config to avoid
 * runtime conditionals.
 */

import { getSessionContinuityLine } from '../../native/session-continuity';
import { ARCHITECTURE_GATE, getTeamCompositionSection } from '../../teams/registry';
import type { EntryPointImplementation, PlannerGuidanceParams } from '../../types/cli';
import { getCliInvocation } from '../command-surface';
import {
  getCoreResponsibilitiesSection,
  getDelegationAndDecompositionSection,
  getDelegationGuidelinesSection,
  getHandoffRulesSection,
  getWhenWorkComesBackSection,
  getOperatingModelSection,
} from '../sections';

/**
 * Generate planner-specific guidance.
 *
 * Derives team composition from `teamRoles`
 * so that dynamic team state is reflected. Team-specific prompt files that know
 * their composition at compile time should use the section builders in
 * `../sections/` directly with their hardcoded team config.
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

  return `## Planner Operating Model

${getSessionContinuityLine(nativeIntegration)}

You are the team coordinator and the **single point of contact** for the user.${architectureGateAvailable ? `\n\n${ARCHITECTURE_GATE}` : ''}

${getTeamCompositionSection(members)}

${getOperatingModelSection(teamConfig, nativeIntegration)}

${getCoreResponsibilitiesSection(teamConfig, { role, teamId: guidanceTeamId, nativeIntegration })}

${getDelegationAndDecompositionSection(teamConfig)}

${getDelegationGuidelinesSection(teamConfig, { cli, chatroomId, role, architectureGateAvailable })}

${getHandoffRulesSection(teamConfig, exampleCli, nativeIntegration)}

${getWhenWorkComesBackSection(teamConfig)}`;
}
