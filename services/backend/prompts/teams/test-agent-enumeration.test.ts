import { AGENT_ROLE_DEFINITIONS, isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import { TEAM_PRESET_IDS, type TeamPresetId } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { getAllTestTeamAgents, getTestTeamAgentRoles } from './test-agent-enumeration';

/** Authored solo membership, in order: product-manager sits before architect. */
const SOLO_MEMBERS = [
  'solo',
  'product-manager',
  'architect',
  'prompt-engineer',
  'triage',
  'uiux-engineer',
  'reviewer',
] as const;

/** Authored permanent membership per preset; specifier sits before builder, prime before refine. */
const PERMANENT_MEMBERS = {
  duo: ['planner', 'builder'],
  solo: ['solo'],
  trio: ['coordinator', 'specifier', 'builder'],
  'trio-v2': ['coordinator', 'prime', 'refine'],
} as const satisfies Record<TeamPresetId, readonly string[]>;

/** Pinned totals: adding a preset member must update this guard deliberately. */
const TOTAL_MEMBERSHIPS = 36;
const TOTAL_PERMANENT_MEMBERSHIPS = 9;

const pairKey = (teamId: string, role: string): string => `${teamId}/${role}`;

/** Pairs the authored role metadata declares, ignoring the helper under test. */
function authoredPairs(options: { permanentOnly: boolean }): string[] {
  return Object.values(AGENT_ROLE_DEFINITIONS)
    .filter((definition) => !options.permanentOnly || !isEphemeralAgentRole(definition.role))
    .flatMap((definition) =>
      definition.teams.map((membership) => pairKey(membership.teamId, definition.role))
    );
}

describe('getTestTeamAgentRoles', () => {
  test('returns authored members in membership order', () => {
    expect(getTestTeamAgentRoles('solo')).toEqual([...SOLO_MEMBERS]);
  });

  test.each(TEAM_PRESET_IDS)('%s resolves its versioned structure id', (teamId) => {
    expect(getTestTeamAgentRoles(`${teamId}@1`)).toEqual(getTestTeamAgentRoles(teamId));
    expect(getTestTeamAgentRoles(`${teamId}@1`).length).toBeGreaterThan(0);
  });

  test.each(TEAM_PRESET_IDS)(
    '%s returns permanent members only when the flag is false',
    (teamId) => {
      expect(getTestTeamAgentRoles(teamId, { includeEphemeral: false })).toEqual([
        ...PERMANENT_MEMBERS[teamId],
      ]);
    }
  );

  test.each(TEAM_PRESET_IDS)('%s includes ephemeral members by default', (teamId) => {
    const members = getTestTeamAgentRoles(teamId);
    expect(getTestTeamAgentRoles(teamId, { includeEphemeral: true })).toEqual([...members]);
    expect(members.filter((role) => isEphemeralAgentRole(role)).length).toBeGreaterThan(0);
    expect(getTestTeamAgentRoles(teamId, { includeEphemeral: false })).toEqual(
      members.filter((role) => !isEphemeralAgentRole(role))
    );
  });

  test('returns an empty array for a custom, unknown, or prototype team id', () => {
    expect(getTestTeamAgentRoles('custom-project')).toEqual([]);
    expect(getTestTeamAgentRoles('project-x')).toEqual([]);
    expect(getTestTeamAgentRoles('constructor')).toEqual([]);
  });

  test('never names a user, custom, retired, or fallback-only role', () => {
    const roles = getAllTestTeamAgents().map(({ role }) => role);
    for (const excluded of [
      'user',
      'tester',
      'designer',
      'enhancer',
      'game-asset-designer',
      'verifier',
      'legacy-role',
    ]) {
      expect(roles).not.toContain(excluded);
    }
  });
});

describe('getAllTestTeamAgents', () => {
  test('returns presets in TEAM_PRESET_IDS order', () => {
    const agents = getAllTestTeamAgents();
    expect([...new Set(agents.map(({ teamId }) => teamId))]).toEqual([...TEAM_PRESET_IDS]);
    expect(agents).toHaveLength(TOTAL_MEMBERSHIPS);
  });

  test('covers every authored membership exactly once', () => {
    const actual = getAllTestTeamAgents({ includeEphemeral: true }).map(({ teamId, role }) =>
      pairKey(teamId, role)
    );
    expect([...actual].sort()).toEqual(authoredPairs({ permanentOnly: false }).sort());
    expect(new Set(actual).size).toBe(actual.length);
  });

  test('covers every permanent membership when ephemeral members are excluded', () => {
    const actual = getAllTestTeamAgents({ includeEphemeral: false }).map(({ teamId, role }) =>
      pairKey(teamId, role)
    );
    expect([...actual].sort()).toEqual(authoredPairs({ permanentOnly: true }).sort());
    expect(actual).toHaveLength(TOTAL_PERMANENT_MEMBERSHIPS);
    expect(actual.every((key) => !isEphemeralAgentRole(key.split('/')[1] ?? ''))).toBe(true);
  });

  test('retains a role that belongs to several teams', () => {
    const agents = getAllTestTeamAgents();
    const teamsOf = (role: string): string[] =>
      agents.filter((agent) => agent.role === role).map(({ teamId }) => teamId);

    expect(teamsOf('builder')).toEqual(['duo', 'trio']);
    expect(teamsOf('coordinator')).toEqual(['trio', 'trio-v2']);
    expect(teamsOf('architect')).toEqual([...TEAM_PRESET_IDS]);
  });
});
