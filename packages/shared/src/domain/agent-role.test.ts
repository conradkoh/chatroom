import { describe, expect, test } from 'vitest';

import {
  AgentRoleLifecycleTag,
  AGENT_ROLE_DEFINITIONS,
  type AgentRoleDefinition,
  type BuiltinAgentRole,
  getAgentRoleClass,
  getAgentRoleClassPolicyForRole,
  getAgentRoleFileEditException,
  getAgentRoleTags,
  getBuiltinRolesForTeam,
  isBuiltinAgentRole,
  getPermanentRoleNames,
  hasAgentRoleTag,
  isRetiredAgentRole,
  isEphemeralAgentRole,
  isPermanentAgentRole,
  sortAgentRolesByClass,
  validateAgentRoleDefinitions,
} from './agent-role';
import {
  AgentRoleClass,
  AGENT_ROLE_CLASSES,
  AGENT_ROLE_CLASS_LABELS,
  AGENT_ROLE_CLASS_POLICIES,
} from './agent-role-class';

describe('agent-role lifecycle tags', () => {
  test('known roles carry exactly one lifecycle tag', () => {
    expect(getAgentRoleTags('planner')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags('builder')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags('solo')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags('architect')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('prompt-engineer')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('triage')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('uiux-engineer')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('researcher')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('product-manager')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect(getAgentRoleTags('reviewer')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    expect('game-asset-designer' in AGENT_ROLE_DEFINITIONS).toBe(false);
    expect(getAgentRoleTags('game-asset-designer')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect('verifier' in AGENT_ROLE_DEFINITIONS).toBe(false);
    expect(getAgentRoleTags('verifier')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect('enhancer' in AGENT_ROLE_DEFINITIONS).toBe(false);
    expect(getAgentRoleTags('enhancer')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(isBuiltinAgentRole('triage')).toBe(true);
    expect(isBuiltinAgentRole('Triage')).toBe(false);
    expect(isBuiltinAgentRole(' triage ')).toBe(false);
    expect(isBuiltinAgentRole('user')).toBe(false);
    expect(isBuiltinAgentRole('game-asset-designer')).toBe(false);
    expect(isBuiltinAgentRole('enhancer')).toBe(false);
    expect(isBuiltinAgentRole('verifier')).toBe(false);
  });

  test('unknown roles default to permanent', () => {
    expect(getAgentRoleTags('custom-role')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags(' custom-role ')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(hasAgentRoleTag('custom-role', AgentRoleLifecycleTag.Permanent)).toBe(true);
    expect(hasAgentRoleTag('custom-role', AgentRoleLifecycleTag.Ephemeral)).toBe(false);
  });

  test('tag helpers are case-insensitive', () => {
    expect(isEphemeralAgentRole('Architect')).toBe(true);
    expect(isEphemeralAgentRole('triage')).toBe(true);
    expect(isEphemeralAgentRole('UIUX-ENGINEER')).toBe(true);
    expect(isEphemeralAgentRole('Researcher')).toBe(true);
    expect(isEphemeralAgentRole('Product-Manager')).toBe(true);
    expect(isEphemeralAgentRole('Reviewer')).toBe(true);
    expect(isEphemeralAgentRole('Game-Asset-Designer')).toBe(false);
    expect(isEphemeralAgentRole('Verifier')).toBe(false);
    expect(isPermanentAgentRole('PLANNER')).toBe(true);
    expect(isRetiredAgentRole('Enhancer')).toBe(true);
    expect(isRetiredAgentRole('ENHANCER')).toBe(true);
    expect(isRetiredAgentRole('Game-Asset-Designer')).toBe(true);
    expect(isRetiredAgentRole('GAME-ASSET-DESIGNER')).toBe(true);
    expect(isRetiredAgentRole('Verifier')).toBe(true);
    expect(isRetiredAgentRole('VERIFIER')).toBe(true);
    expect(isRetiredAgentRole('architect')).toBe(false);
  });

  test('filters ephemeral roles from a team role list', () => {
    expect(
      getPermanentRoleNames([
        'planner',
        'architect',
        'triage',
        'uiux-engineer',
        'builder',
        'enhancer',
      ])
    ).toEqual(['planner', 'builder']);
    expect(
      getPermanentRoleNames(['solo', 'architect', 'triage', 'uiux-engineer', 'enhancer'])
    ).toEqual(['solo']);
    expect(getPermanentRoleNames(['researcher'])).toEqual([]);
    expect(getPermanentRoleNames(['product-manager'])).toEqual([]);
    expect(getPermanentRoleNames(['reviewer'])).toEqual([]);
    expect(getPermanentRoleNames(['game-asset-designer'])).toEqual([]);
    expect(getPermanentRoleNames(['verifier'])).toEqual([]);
    expect(getPermanentRoleNames(['architect'])).toEqual([]);
    expect(getPermanentRoleNames(['prompt-engineer'])).toEqual([]);
    expect(getPermanentRoleNames(['triage'])).toEqual([]);
    expect(getPermanentRoleNames(['uiux-engineer'])).toEqual([]);
  });

  test('reviewer is the only review-class role and belongs to every preset team', () => {
    const duoRoles = getBuiltinRolesForTeam('duo');
    expect(duoRoles).toContain('reviewer');
    expect(duoRoles.indexOf('reviewer')).toBe(duoRoles.indexOf('triage') + 1);
    expect(duoRoles.indexOf('reviewer')).toBe(duoRoles.indexOf('uiux-engineer') - 1);
    const soloRoles = getBuiltinRolesForTeam('solo');
    expect(soloRoles[soloRoles.length - 1]).toBe('reviewer');
    for (const teamId of ['duo', 'solo', 'trio', 'trio-v2'] as const) {
      const reviewRoles = getBuiltinRolesForTeam(teamId).filter(
        (role) => getAgentRoleClass(role) === AgentRoleClass.Review
      );
      expect(reviewRoles).toEqual(['reviewer']);
    }
    expect(getAgentRoleTags('reviewer')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
  });

  test('product-manager is an ephemeral role ordered directly after each entry point in all three teams', () => {
    for (const teamId of ['duo', 'solo', 'trio'] as const) {
      const roles = getBuiltinRolesForTeam(teamId);
      expect(roles).toContain('product-manager');
      expect(roles.indexOf('product-manager')).toBe(1);
      expect(getAgentRoleTags('product-manager')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    }
    expect(getBuiltinRolesForTeam('duo')[0]).toBe('planner');
    expect(getBuiltinRolesForTeam('solo')[0]).toBe('solo');
    expect(getBuiltinRolesForTeam('trio')[0]).toBe('coordinator');
  });

  test('prompt-engineer is an ephemeral role ordered directly after architect in all three teams', () => {
    for (const teamId of ['duo', 'solo', 'trio'] as const) {
      const roles = getBuiltinRolesForTeam(teamId);
      expect(roles).toContain('prompt-engineer');
      expect(roles.indexOf('prompt-engineer')).toBe(roles.indexOf('architect') + 1);
      expect(getAgentRoleTags('prompt-engineer')).toEqual([AgentRoleLifecycleTag.Ephemeral]);
    }
  });

  test('trio has coordinator, specifier, and builder with duo-mirrored ordering', () => {
    expect(getBuiltinRolesForTeam('trio')).toEqual([
      'coordinator',
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'specifier',
      'builder',
    ]);
    expect(getAgentRoleTags('coordinator')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags('specifier')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getBuiltinRolesForTeam('duo')).not.toContain('coordinator');
    expect(getBuiltinRolesForTeam('solo')).not.toContain('coordinator');
    expect(getBuiltinRolesForTeam('duo')).not.toContain('specifier');
    expect(getBuiltinRolesForTeam('solo')).not.toContain('specifier');
    expect(getBuiltinRolesForTeam('trio')).not.toContain('planner');
  });

  test('trio-v2 replaces specifier and builder with permanent prime and refine', () => {
    expect(getBuiltinRolesForTeam('trio-v2')).toEqual([
      'coordinator',
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'prime',
      'refine',
    ]);
    expect(getAgentRoleTags('prime')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleTags('refine')).toEqual([AgentRoleLifecycleTag.Permanent]);
    expect(getAgentRoleFileEditException('prime')).toBe('');
    expect(getAgentRoleFileEditException('refine')).toBe('');
    expect(AGENT_ROLE_DEFINITIONS.prime).not.toHaveProperty('fileEditException');
    expect(AGENT_ROLE_DEFINITIONS.refine).not.toHaveProperty('fileEditException');
    expect(AGENT_ROLE_DEFINITIONS.prime.teams).toEqual([{ teamId: 'trio-v2', order: 48 }]);
    expect(AGENT_ROLE_DEFINITIONS.refine.teams).toEqual([{ teamId: 'trio-v2', order: 50 }]);
    expect(AGENT_ROLE_DEFINITIONS.coordinator.teams).toContainEqual({
      teamId: 'trio-v2',
      order: 10,
    });
  });

  test('authored definitions have one lifecycle and nonempty unique valid team memberships', () => {
    const definitions = Object.values(AGENT_ROLE_DEFINITIONS);
    expect(() => validateAgentRoleDefinitions(definitions)).not.toThrow();
    expect(
      Object.entries(AGENT_ROLE_DEFINITIONS).every(([key, definition]) => key === definition.role)
    ).toBe(true);
    expect(new Set(definitions.map(({ role }) => role)).size).toBe(definitions.length);
    for (const definition of definitions) {
      expect(definition.tags).toHaveLength(1);
      expect(definition.teams.length).toBeGreaterThan(0);
      expect(new Set(definition.teams.map(({ teamId }) => teamId)).size).toBe(
        definition.teams.length
      );
      for (const membership of definition.teams) {
        expect(Number.isSafeInteger(membership.order)).toBe(true);
        expect(membership.order).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('rejects a definition without team membership', () => {
    const malformed = [{ role: 'reviewer', tags: [AgentRoleLifecycleTag.Permanent] }];
    expect(() =>
      validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" must declare at least one team membership');
  });

  test('rejects an empty team membership list and unknown team IDs', () => {
    const emptyMembership = [
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(emptyMembership as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" must declare at least one team membership');

    const unknownTeam = [
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'other', order: 10 }],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(unknownTeam as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" has unknown team "other"');
  });

  test('rejects duplicate membership of one role in the same team', () => {
    const malformed = [
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [
          { teamId: 'duo', order: 10 },
          { teamId: 'duo', order: 20 },
        ],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" has duplicate membership in team "duo"');
  });

  test('rejects colliding order values between distinct roles in one team', () => {
    const malformed = [
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'duo', order: 10 }],
      },
      {
        role: 'tester',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'duo', order: 10 }],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "tester" order 10 for team "duo" conflicts with role "reviewer"');
  });

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid membership order %s',
    (order) => {
      const malformed = [
        {
          role: 'reviewer',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order }],
        },
      ];
      expect(() =>
        validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
      ).toThrow(`Agent role "reviewer" has invalid order "${String(order)}" for team "duo"`);
    }
  );

  test.each([
    {
      label: 'multiple lifecycle tags',
      definitions: [
        {
          role: 'reviewer',
          tags: [AgentRoleLifecycleTag.Permanent, AgentRoleLifecycleTag.Ephemeral],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "reviewer" must declare exactly one recognized lifecycle tag',
    },
    {
      label: 'noncanonical names',
      definitions: [
        {
          role: 'Reviewer',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "Reviewer" must have a normalized nonempty name',
    },
    {
      label: 'retired enhancer role',
      definitions: [
        {
          role: 'enhancer',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "enhancer" is reserved or retired',
    },
    {
      label: 'retired game-asset-designer role',
      definitions: [
        {
          role: 'game-asset-designer',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "game-asset-designer" is reserved or retired',
    },
    {
      label: 'retired verifier role',
      definitions: [
        {
          role: 'verifier',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "verifier" is reserved or retired',
    },
    {
      label: 'reserved user role',
      definitions: [
        {
          role: 'user',
          tags: [AgentRoleLifecycleTag.Permanent],
          teams: [{ teamId: 'duo', order: 10 }],
        },
      ],
      expectedError: 'Agent role "user" is reserved or retired',
    },
  ])('rejects $label definitions', ({ definitions, expectedError }) => {
    expect(() =>
      validateAgentRoleDefinitions(definitions as unknown as readonly AgentRoleDefinition[])
    ).toThrow(expectedError);
  });

  test('rejects duplicate normalized names', () => {
    const malformed = [
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'duo', order: 10 }],
      },
      {
        role: 'reviewer',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'solo', order: 10 }],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" duplicates normalized role "reviewer"');
  });
});

describe('agent-role classes', () => {
  const EXPECTED_CLASSES: Readonly<Record<string, AgentRoleClass>> = {
    coordinator: AgentRoleClass.Work,
    specifier: AgentRoleClass.Coordination,
    planner: AgentRoleClass.Coordination,
    researcher: AgentRoleClass.Exploration,
    triage: AgentRoleClass.Exploration,
    architect: AgentRoleClass.Planning,
    'product-manager': AgentRoleClass.Planning,
    'uiux-engineer': AgentRoleClass.Planning,
    reviewer: AgentRoleClass.Review,
    builder: AgentRoleClass.Work,
    'prompt-engineer': AgentRoleClass.Work,
    solo: AgentRoleClass.Work,
    prime: AgentRoleClass.Work,
    refine: AgentRoleClass.Work,
  };

  test('every builtin role declares exactly one class from the table', () => {
    expect(Object.keys(AGENT_ROLE_DEFINITIONS).sort()).toEqual(
      Object.keys(EXPECTED_CLASSES).sort()
    );
    for (const [role, roleClass] of Object.entries(EXPECTED_CLASSES)) {
      expect(AGENT_ROLE_DEFINITIONS[role as BuiltinAgentRole].roleClass).toBe(roleClass);
      expect(getAgentRoleClass(role)).toBe(roleClass);
    }
  });

  test('every class has at least one role, a policy, a label and an order entry', () => {
    for (const roleClass of AGENT_ROLE_CLASSES) {
      expect(Object.values(EXPECTED_CLASSES)).toContain(roleClass);
      expect(AGENT_ROLE_CLASS_LABELS[roleClass]).toBe(
        roleClass.charAt(0).toUpperCase() + roleClass.slice(1)
      );
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule).toContain(roleClass);
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].documentKinds).toContain('note');
    }
    expect(Object.keys(AGENT_ROLE_CLASS_POLICIES).sort()).toEqual([...AGENT_ROLE_CLASSES].sort());
  });

  test('only work permits file edits', () => {
    for (const roleClass of AGENT_ROLE_CLASSES) {
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEdits).toBe(
        roleClass === AgentRoleClass.Work ? 'allowed' : 'forbidden'
      );
    }
  });

  test('triage is the only role with a declared edit exception', () => {
    expect(getAgentRoleFileEditException('triage')).toBe(
      'Exception: the single regression test your own guidance permits as evidence.'
    );
    expect(AGENT_ROLE_DEFINITIONS.coordinator).not.toHaveProperty('fileEditException');
    for (const role of ['researcher', 'builder', 'coordinator', 'prompt-engineer', 'tester', '']) {
      expect(getAgentRoleFileEditException(role)).toBe('');
    }
  });

  test('class lookup is case-insensitive and undefined for non-builtin roles', () => {
    expect(getAgentRoleClass('Architect')).toBe(AgentRoleClass.Planning);
    expect(getAgentRoleClass(' UIUX-ENGINEER ')).toBe(AgentRoleClass.Planning);
    expect(getAgentRoleClassPolicyForRole('Builder')).toBe(
      AGENT_ROLE_CLASS_POLICIES[AgentRoleClass.Work]
    );
    for (const role of [
      'user',
      'enhancer',
      'game-asset-designer',
      'verifier',
      'tester',
      'custom-role',
      'designer',
      '',
    ]) {
      expect(getAgentRoleClass(role)).toBeUndefined();
      expect(getAgentRoleClassPolicyForRole(role)).toBeUndefined();
    }
  });

  test('orders roles by class, then by name inside a class, with unclassified last', () => {
    expect(
      sortAgentRolesByClass([
        'tester',
        'builder',
        'architect',
        'researcher',
        'coordinator',
        'reviewer',
      ])
    ).toEqual(['architect', 'researcher', 'reviewer', 'builder', 'coordinator', 'tester']);
    expect(sortAgentRolesByClass([])).toEqual([]);
  });

  test('alphabetical order inside a class is case-insensitive and keeps the first spelling', () => {
    expect(sortAgentRolesByClass(['Builder', 'builder', 'solo', 'Architect'])).toEqual([
      'Architect',
      'Builder',
      'builder',
      'solo',
    ]);
  });

  test('rejects a definition whose class is not a class member', () => {
    const malformed = [
      {
        role: 'reviewer',
        roleClass: 'orchestrator',
        tags: [AgentRoleLifecycleTag.Permanent],
        teams: [{ teamId: 'duo', order: 10 }],
      },
    ];
    expect(() =>
      validateAgentRoleDefinitions(malformed as unknown as readonly AgentRoleDefinition[])
    ).toThrow('Agent role "reviewer" declares an unknown role class "orchestrator"');
  });
});
