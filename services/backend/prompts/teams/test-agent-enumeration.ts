// fallow-ignore-file unused-file
/**
 * Preset agent matrix for prompt tests.
 *
 * Enumerates the agents a preset team actually authors: shared role metadata filtered
 * by team membership and lifecycle. Unlike `rolesUnderCharacterisation`, this helper
 * reports real membership, so a matrix test exercises exactly the agents a team ships.
 * Test-only: production code reads `TEAM_PRESETS` or the role metadata directly.
 */

import { getBuiltinRolesForTeam, getPermanentRoleNames } from '@workspace/shared/domain/agent-role';
import {
  getTeamPresetId,
  TEAM_PRESET_IDS,
  type TeamPresetId,
} from '@workspace/shared/domain/team-presets';

/**
 * Roles one preset team authors, in authored membership order.
 *
 * Accepts a canonical key (`trio-v2`) or a versioned structure key (`trio-v2@1`).
 * Returns `[]` for a custom or unknown team. Role metadata never names users, custom
 * roles, retired roles, or fallback-only roles, so none can appear here. When
 * `includeEphemeral` is false, returns permanent members only; it defaults to true.
 */
export function getTestTeamAgentRoles(
  teamId: string,
  options: { includeEphemeral?: boolean } = {}
): readonly string[] {
  const presetId = getTeamPresetId(teamId);
  if (presetId === undefined) return [];
  const roles = getBuiltinRolesForTeam(presetId);
  return (options.includeEphemeral ?? true) ? [...roles] : getPermanentRoleNames(roles);
}

/**
 * Every preset and role pair, in `TEAM_PRESET_IDS` order, then authored membership order.
 *
 * A role that belongs to several teams appears once per team.
 */
export function getAllTestTeamAgents(
  options: { includeEphemeral?: boolean } = {}
): readonly { readonly teamId: TeamPresetId; readonly role: string }[] {
  return TEAM_PRESET_IDS.flatMap((teamId) =>
    getTestTeamAgentRoles(teamId, options).map((role) => ({ teamId, role }))
  );
}
