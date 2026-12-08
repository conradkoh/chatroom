/**
 * Roster-derived team composition section for the compatibility callers.
 *
 * The legacy planner, the Duo planner, and the Solo prompt pass the room's configured
 * roles here, so this stays outside the per-team folders. The label correction for a
 * Solo roster that names specialists is deferred by design `mn7924jbpvan9gw9dqpwxb2trs8kq37f@1`.
 */

import { AGENT_PRESENCE_NOTE } from '../cli/sections/inter-role-handoff-rule';

export function getTeamCompositionSection(teamMembers: string[]): string {
  const isSoloRole = teamMembers.length === 1 && teamMembers[0]?.toLowerCase() === 'solo';
  const nonPlannerMembers = teamMembers.filter((r) => r.toLowerCase() !== 'planner');

  if (isSoloRole || nonPlannerMembers.length === 0) {
    return `**Team composition:** Solo team — you handle planning and implementation yourself.`;
  }

  const roleList = nonPlannerMembers.map((r) => `\`${r}\``).join(', ');

  return `**Team composition:** Duo team — you coordinate with ${roleList} for implementation.

${AGENT_PRESENCE_NOTE}`;
}
