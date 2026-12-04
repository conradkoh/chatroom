/**
 * Characterisation snapshots for an unknown/custom team's role prompts.
 *
 * No preset matches this team, so its prompts resolve through the frozen
 * legacy catalogue fallback. Pins, for every role it renders, the per-message
 * role prompt and the init system prompt in CLI and native variants. Captured
 * before the per-team isolation refactor; must stay byte-identical after it.
 */

import { describe, expect, test } from 'vitest';

import { composeRoleGuidance } from '../../role-guidance';
import { WRITING_STANDARD } from '../../sections/writing-standard';
import {
  CHARACTERISATION_CHATROOM_ID,
  CHARACTERISATION_CONVEX_URL,
  renderInitSystemPrompt,
  renderRolePrompt,
  rolesUnderCharacterisation,
  type CharacterisationTeam,
} from '../role-prompt-characterisation';

const TEAM: CharacterisationTeam = {
  teamId: 'characterisation-custom-team',
  teamName: 'Custom Team',
  teamRoles: ['tester', 'architect', 'builder', 'specifier'],
};

describe('custom team role prompts (characterisation)', () => {
  test.each(rolesUnderCharacterisation(TEAM))('%s role prompt', (role) => {
    expect(renderRolePrompt(TEAM, role)).toMatchSnapshot();
  });

  test.each(rolesUnderCharacterisation(TEAM))('%s init prompt (cli)', (role) => {
    expect(renderInitSystemPrompt(TEAM, role)).toMatchSnapshot();
  });

  test.each(rolesUnderCharacterisation(TEAM))('%s init prompt (native)', (role) => {
    expect(renderInitSystemPrompt(TEAM, role, 'claude-sdk')).toMatchSnapshot();
  });

  test.each(['pair', 'squad'])(
    'room named %s resolves the shared writing standard once in init and recovery prompts',
    (teamName) => {
      const team: CharacterisationTeam = { ...TEAM, teamName };
      const role = 'tester';

      for (const prompt of [
        renderInitSystemPrompt(team, role),
        renderInitSystemPrompt(team, role, 'claude-sdk'),
      ]) {
        expect(prompt).toContain(WRITING_STANDARD);
        expect(prompt.match(/^## Writing standard$/gm)).toHaveLength(1);
      }

      const recovery = composeRoleGuidance({
        chatroomId: CHARACTERISATION_CHATROOM_ID,
        role,
        teamId: team.teamId,
        teamName: team.teamName,
        teamRoles: [...team.teamRoles],
        convexUrl: CHARACTERISATION_CONVEX_URL,
        commandSurface: 'main',
      });
      expect(recovery).toMatch(/^## Writing standard\n/);
      expect(recovery).toContain(WRITING_STANDARD);
      expect(recovery.match(/^## Writing standard$/gm)).toHaveLength(1);
    }
  );

  test('shared writing standard stays within 160 words', () => {
    expect(WRITING_STANDARD.trim().split(/\s+/).length).toBeLessThanOrEqual(160);
  });
});
