/**
 * Renders role prompts for the per-team characterisation snapshots.
 *
 * Every snapshot goes through the public composers (`generateRolePrompt`,
 * `composeInitPrompt`), so a snapshot pins the exact bytes a harness receives.
 * Test-only helper: imported by the `*-role-prompts.snapshot.test.ts` files.
 */

import { AGENT_ROLE_DEFINITIONS } from '@workspace/shared/domain/agent-role';
import { TEAM_PRESETS, getTeamPresetId } from '@workspace/shared/domain/team-presets';

import { composeInitPrompt, generateRolePrompt } from '../generator';

export const CHARACTERISATION_CHATROOM_ID = 'characterisation-chatroom';
export const CHARACTERISATION_CONVEX_URL = 'http://127.0.0.1:3210';

/** Team identity as the prompt layer receives it from a room. */
export interface CharacterisationTeam {
  teamId: string;
  teamName: string;
  teamRoles: string[];
}

/** Roles outside every preset's membership: custom-role and legacy fallbacks. */
const FALLBACK_ROLES = [
  'tester',
  'enhancer',
  'game-asset-designer',
  'verifier',
  'designer',
  'legacy-role',
];

/** Roles authored by the three legacy presets; pinned so a new preset cannot grow their snapshots. */
const LEGACY_PRESET_ROLES = new Set([
  ...TEAM_PRESETS.duo.roles,
  ...TEAM_PRESETS.solo.roles,
  ...TEAM_PRESETS.trio.roles,
]);

/**
 * Every role rendered for a team: its members, the preset roles, and fallbacks.
 * Legacy teams freeze the union of duo, solo and trio so a new builtin role
 * cannot change their snapshots; trio-v2 renders the full builtin role set.
 */
export function rolesUnderCharacterisation(team: CharacterisationTeam): string[] {
  const presetRoles =
    getTeamPresetId(team.teamId) === 'trio-v2'
      ? Object.keys(AGENT_ROLE_DEFINITIONS)
      : [...LEGACY_PRESET_ROLES];
  return [...new Set([...team.teamRoles, ...presetRoles, ...FALLBACK_ROLES])];
}

/** Per-message role prompt, as rendered by `generateRolePrompt`. */
export function renderRolePrompt(team: CharacterisationTeam, role: string): string {
  return generateRolePrompt({
    chatroomId: CHARACTERISATION_CHATROOM_ID,
    role,
    teamId: team.teamId,
    teamName: team.teamName,
    teamRoles: [...team.teamRoles],
    availableHandoffRoles: [...team.teamRoles.filter((member) => member !== role), 'user'],
    convexUrl: CHARACTERISATION_CONVEX_URL,
  });
}

/** Init system prompt, as rendered by `composeInitPrompt`. `agentHarness` undefined = CLI variant. */
export function renderInitSystemPrompt(
  team: CharacterisationTeam,
  role: string,
  agentHarness?: 'claude-sdk'
): string {
  return composeInitPrompt({
    chatroomId: CHARACTERISATION_CHATROOM_ID,
    role,
    teamId: team.teamId,
    teamName: team.teamName,
    teamRoles: [...team.teamRoles],
    convexUrl: CHARACTERISATION_CONVEX_URL,
    agentType: 'unset',
    agentHarness,
  }).systemPrompt;
}
