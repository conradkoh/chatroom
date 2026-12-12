import { describe, expect, test } from 'vitest';

import {
  AgentRoleLifecycleTag,
  AGENT_ROLE_DEFINITIONS,
  getAgentRoleTags,
  getBuiltinRolesForTeam,
} from './agent-role';
import { TEAM_PRESET_IDS } from './team-kind';
import {
  DEFAULT_TEAM_PRESET_ID,
  TEAM_PRESET_IDS as PRESET_IDS,
  TEAM_STRUCTURE_IDS,
  TEAM_PRESETS,
  getTeamStructure,
  getPermanentRolesForPreset,
  getHandoffSessionPolicy,
  getTeamPreset,
  getTeamStructureId,
  listTeamPresetIds,
  orderTeamRolesForStartAll,
  type TeamStructure,
} from './team-presets';

const expectedStructures = {
  duo: [
    { role: 'planner', lifecycle: 'permanent', optional: false },
    { role: 'product-manager', lifecycle: 'ephemeral', optional: true },
    { role: 'architect', lifecycle: 'ephemeral', optional: true },
    { role: 'prompt-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'researcher', lifecycle: 'ephemeral', optional: true },
    { role: 'triage', lifecycle: 'ephemeral', optional: true },
    { role: 'reviewer', lifecycle: 'ephemeral', optional: true },
    { role: 'uiux-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'game-asset-designer', lifecycle: 'ephemeral', optional: true },
    { role: 'verifier', lifecycle: 'ephemeral', optional: true },
    { role: 'builder', lifecycle: 'permanent', optional: false },
  ],
  solo: [
    { role: 'solo', lifecycle: 'permanent', optional: false },
    { role: 'product-manager', lifecycle: 'ephemeral', optional: true },
    { role: 'architect', lifecycle: 'ephemeral', optional: true },
    { role: 'prompt-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'triage', lifecycle: 'ephemeral', optional: true },
    { role: 'uiux-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'verifier', lifecycle: 'ephemeral', optional: true },
  ],
  trio: [
    { role: 'coordinator', lifecycle: 'permanent', optional: false },
    { role: 'product-manager', lifecycle: 'ephemeral', optional: true },
    { role: 'architect', lifecycle: 'ephemeral', optional: true },
    { role: 'prompt-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'researcher', lifecycle: 'ephemeral', optional: true },
    { role: 'triage', lifecycle: 'ephemeral', optional: true },
    { role: 'reviewer', lifecycle: 'ephemeral', optional: true },
    { role: 'uiux-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'game-asset-designer', lifecycle: 'ephemeral', optional: true },
    { role: 'verifier', lifecycle: 'ephemeral', optional: true },
    { role: 'specifier', lifecycle: 'permanent', optional: false },
    { role: 'builder', lifecycle: 'permanent', optional: false },
  ],
  'trio-v2': [
    { role: 'coordinator', lifecycle: 'permanent', optional: false },
    { role: 'product-manager', lifecycle: 'ephemeral', optional: true },
    { role: 'architect', lifecycle: 'ephemeral', optional: true },
    { role: 'prompt-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'researcher', lifecycle: 'ephemeral', optional: true },
    { role: 'triage', lifecycle: 'ephemeral', optional: true },
    { role: 'reviewer', lifecycle: 'ephemeral', optional: true },
    { role: 'uiux-engineer', lifecycle: 'ephemeral', optional: true },
    { role: 'game-asset-designer', lifecycle: 'ephemeral', optional: true },
    { role: 'verifier', lifecycle: 'ephemeral', optional: true },
    { role: 'prime', lifecycle: 'permanent', optional: false },
    { role: 'refine', lifecycle: 'permanent', optional: false },
  ],
} as const;

describe('team presets', () => {
  test('canonical duo, solo, and trio shapes include optional ephemeral support roles', () => {
    expect(TEAM_PRESETS.duo).toMatchObject({
      name: 'Duo',
      structureId: 'duo@1',
      description:
        'A planner and builder working as a pair, planner as coordinator, with optional ephemeral architect, prompt-engineer, product-manager, researcher, triage, reviewer, uiux-engineer, game-asset-designer, and verifier roles',
      roles: [
        'planner',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'builder',
      ],
      entryPoint: 'planner',
    });
    expect(TEAM_PRESETS.solo).toMatchObject({
      name: 'Solo',
      structureId: 'solo@1',
      description:
        'A single agent working independently, with optional ephemeral architect, prompt-engineer, product-manager, triage, uiux-engineer, and verifier roles',
      roles: [
        'solo',
        'product-manager',
        'architect',
        'prompt-engineer',
        'triage',
        'uiux-engineer',
        'verifier',
      ],
      entryPoint: 'solo',
    });
    expect(TEAM_PRESETS.trio).toMatchObject({
      name: 'Trio',
      structureId: 'trio@1',
      description:
        'A coordinator, specifier, and builder: the coordinator owns the user conversation and routes all work, the specifier turns each work package into one code-level builder brief, with optional ephemeral architect, prompt-engineer, product-manager, researcher, triage, reviewer, uiux-engineer, game-asset-designer, and verifier roles',
      roles: [
        'coordinator',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'specifier',
        'builder',
      ],
      entryPoint: 'coordinator',
    });
    expect(TEAM_PRESETS['trio-v2']).toMatchObject({
      name: 'Trio v2',
      structureId: 'trio-v2@1',
      description:
        'A coordinator routes work, Prime implements it, and Refine improves it using the Project Stability Pyramid.',
      entryPoint: 'coordinator',
      handoffGraph: 'enforced',
      roles: [
        'coordinator',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'prime',
        'refine',
      ],
    });
    expect(DEFAULT_TEAM_PRESET_ID).toBe('trio-v2');
    expect(PRESET_IDS).toBe(TEAM_PRESET_IDS);
    expect(TEAM_STRUCTURE_IDS).toEqual({
      duo: 'duo@1',
      solo: 'solo@1',
      trio: 'trio@1',
      'trio-v2': 'trio-v2@1',
    });
  });

  test.each(TEAM_PRESET_IDS)(
    '%s structure derives from unique ordered metadata membership',
    (teamId) => {
      const preset = TEAM_PRESETS[teamId];
      const orderedMemberships = Object.values(AGENT_ROLE_DEFINITIONS)
        .flatMap((definition) =>
          definition.teams
            .filter((membership) => membership.teamId === teamId)
            .map(({ order }) => ({ role: definition.role, order }))
        )
        .sort((left, right) => left.order - right.order);
      expect(preset.roles).toEqual(orderedMemberships.map(({ role }) => role));
      expect(preset.roles).toEqual(getBuiltinRolesForTeam(teamId));
      expect(new Set(preset.roles).size).toBe(preset.roles.length);
      expect(new Set(orderedMemberships.map(({ order }) => order)).size).toBe(
        orderedMemberships.length
      );
      expect(preset.roles).toContain(preset.entryPoint);
      expect(getAgentRoleTags(preset.entryPoint)).toEqual([AgentRoleLifecycleTag.Permanent]);
      expect(getTeamStructure({ teamId }).roles).toEqual(expectedStructures[teamId]);
    }
  );

  test('lists and resolves known preset IDs', () => {
    expect(listTeamPresetIds()).toEqual(['duo', 'solo', 'trio', 'trio-v2']);
    expect(getTeamPreset('duo')).toBe(TEAM_PRESETS.duo);
    expect(getTeamPreset('duo@1')).toBe(TEAM_PRESETS.duo);
    expect(getTeamPreset('solo')).toBe(TEAM_PRESETS.solo);
    expect(getTeamPreset('solo@1')).toBe(TEAM_PRESETS.solo);
    expect(getTeamPreset('trio')).toBe(TEAM_PRESETS.trio);
    expect(getTeamPreset('TRIO@1')).toBe(TEAM_PRESETS.trio);
    expect(getTeamPreset('trio-v2')).toBe(TEAM_PRESETS['trio-v2']);
    expect(getTeamPreset('trio-v2@1')).toBe(TEAM_PRESETS['trio-v2']);
    expect(getTeamStructureId('duo')).toBe('duo@1');
    expect(getTeamStructureId('solo')).toBe('solo@1');
    expect(getTeamStructureId('trio')).toBe('trio@1');
    expect(getTeamStructureId('trio-v2')).toBe('trio-v2@1');
    expect(getTeamPreset('unknown')).toBeUndefined();
  });

  test('permanent roles include only the permanent entry-point roles', () => {
    expect(getPermanentRolesForPreset('duo')).toEqual(['planner', 'builder']);
    expect(getPermanentRolesForPreset('solo')).toEqual(['solo']);
    expect(getPermanentRolesForPreset('trio')).toEqual(['coordinator', 'specifier', 'builder']);
    expect(getPermanentRolesForPreset('trio-v2')).toEqual(['coordinator', 'prime', 'refine']);
  });

  test('unknown teams retain caller-provided role strings and entry point', () => {
    expect(
      getTeamStructure({
        teamId: ' custom-team ',
        teamName: 'Custom Team',
        persistedRoles: ['designer', 'enhancer'],
        persistedEntryPoint: 'designer',
      })
    ).toEqual({
      teamId: ' custom-team ',
      teamStructureId: 'custom-team',
      teamName: 'Custom Team',
      entryPoint: 'designer',
      roles: [
        { role: 'designer', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
        { role: 'enhancer', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
      ],
    });
  });

  test('repeated canonical reads are deterministic and return fresh role objects', () => {
    const first = getTeamStructure({ teamId: 'duo', persistedRoles: ['planner', 'builder'] });
    const second = getTeamStructure({ teamId: 'duo', persistedRoles: ['planner', 'builder'] });
    expect(second).toEqual(first);
    expect(second.roles).not.toBe(first.roles);
    expect(second.roles[0]).not.toBe(first.roles[0]);
  });

  test.each([
    [
      'duo',
      'duo@1',
      'Duo',
      'planner',
      [
        'planner',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'builder',
      ],
    ],
    [
      'duo@1',
      'duo@1',
      'Duo',
      'planner',
      [
        'planner',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'builder',
      ],
    ],
    [
      'solo',
      'solo@1',
      'Solo',
      'solo',
      [
        'solo',
        'product-manager',
        'architect',
        'prompt-engineer',
        'triage',
        'uiux-engineer',
        'verifier',
      ],
    ],
    [
      'solo@1',
      'solo@1',
      'Solo',
      'solo',
      [
        'solo',
        'product-manager',
        'architect',
        'prompt-engineer',
        'triage',
        'uiux-engineer',
        'verifier',
      ],
    ],
  ] as const)(
    'resolves %s from persisted roles that omit triage',
    (teamId, teamStructureId, teamName, entryPoint, roles) => {
      const structure = getTeamStructure({
        teamId,
        persistedRoles: teamName === 'Duo' ? ['planner', 'builder'] : ['solo'],
      });
      expect(structure).toMatchObject({
        teamId: teamStructureId.split('@')[0],
        teamStructureId,
        teamName,
        entryPoint,
        roles: roles.map((role) => ({
          role,
          lifecycle: [
            'product-manager',
            'architect',
            'prompt-engineer',
            'researcher',
            'triage',
            'reviewer',
            'uiux-engineer',
            'game-asset-designer',
            'verifier',
          ].includes(role)
            ? 'ephemeral'
            : 'permanent',
          optional: [
            'product-manager',
            'architect',
            'prompt-engineer',
            'researcher',
            'triage',
            'reviewer',
            'uiux-engineer',
            'game-asset-designer',
            'verifier',
          ].includes(role),
        })),
      });
      expect(structure.roles.find(({ role }) => role === 'triage')).toEqual({
        role: 'triage',
        lifecycle: 'ephemeral',
        optional: true,
      });
      expect(
        getTeamStructure({ teamId: 'duo' }).roles.some(({ role }) => role === 'enhancer')
      ).toBe(false);
    }
  );
});

describe('start-all role order', () => {
  test('starts the entry point first, then permanent roles, then ephemeral roles', () => {
    // The preset lists prime and refine after the ephemeral roles, so this
    // assertion fails unless the start-all sequence reorders the team.
    expect(
      orderTeamRolesForStartAll(getTeamStructure({ teamId: 'trio-v2' })).map(({ role }) => role)
    ).toEqual([
      'coordinator',
      'prime',
      'refine',
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'game-asset-designer',
      'verifier',
    ]);
  });

  test('keeps an ephemeral entry point first and preserves each group order', () => {
    const structure: Pick<TeamStructure, 'roles' | 'entryPoint'> = {
      entryPoint: 'architect',
      roles: [
        { role: 'planner', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
        { role: 'architect', lifecycle: AgentRoleLifecycleTag.Ephemeral, optional: true },
        { role: 'designer', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
        { role: 'verifier', lifecycle: AgentRoleLifecycleTag.Ephemeral, optional: true },
        { role: 'builder', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
      ],
    };

    expect(orderTeamRolesForStartAll(structure).map(({ role }) => role)).toEqual([
      'architect',
      'planner',
      'designer',
      'builder',
      'verifier',
    ]);
    expect(structure.roles.map(({ role }) => role)).toEqual([
      'planner',
      'architect',
      'designer',
      'verifier',
      'builder',
    ]);
  });
});

describe('handoff graph policy', () => {
  test('duo and solo are advisory while trio is enforced', () => {
    expect(TEAM_PRESETS.duo.handoffGraph).toBe('advisory');
    expect(TEAM_PRESETS.solo.handoffGraph).toBe('advisory');
    expect(TEAM_PRESETS.trio.handoffGraph).toBe('enforced');
    expect(TEAM_PRESETS['trio-v2'].handoffGraph).toBe('enforced');
    expect(TEAM_PRESETS.duo.handoffSessionRules).toEqual([]);
    expect(TEAM_PRESETS.solo.handoffSessionRules).toEqual([]);
  });

  test.each(TEAM_PRESET_IDS)('%s session rules name only team members', (teamId) => {
    const preset = TEAM_PRESETS[teamId];
    for (const rule of preset.handoffSessionRules) {
      if (rule.from !== '*') expect(preset.roles).toContain(rule.from);
      expect(preset.roles).toContain(rule.to);
    }
  });

  test.each([
    ['trio', 'coordinator', 'specifier', 'new'],
    ['trio', 'builder', 'specifier', 'continue'],
    ['trio', 'specifier', 'builder', 'new'],
    ['trio', 'specifier', 'coordinator', 'continue'],
    ['trio', 'architect', 'coordinator', 'continue'],
    ['trio', 'Reviewer', 'COORDINATOR', 'continue'],
    ['trio', 'coordinator', 'architect', undefined],
    ['trio-v2', 'coordinator', 'prime', 'new'],
    ['trio-v2', 'coordinator', 'refine', 'new'],
    ['trio-v2', 'prime', 'refine', 'new'],
    ['trio-v2', 'refine', 'coordinator', 'continue'],
    ['trio-v2', 'prime', 'coordinator', 'continue'],
    ['trio-v2', 'refine', 'prime', undefined],
    ['trio-v2@1', 'coordinator', 'refine', 'new'],
    ['duo', 'planner', 'builder', undefined],
    ['solo', 'solo', 'architect', undefined],
    ['quartet', 'coordinator', 'specifier', undefined],
    ['trio@1', 'coordinator', 'specifier', 'new'],
  ] as const)(
    'getHandoffSessionPolicy(%s, %s, %s) resolves to %s',
    (teamId, fromRole, toRole, expected) => {
      expect(getHandoffSessionPolicy(teamId, fromRole, toRole)).toBe(expected);
    }
  );
});
