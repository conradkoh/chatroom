import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import type { RoleIdentity } from '../types/role-identity';
import { CUSTOM_TEAM_ROLE_IDENTITY } from './custom/prompts/role-identity';
import { resolveRoleIdentity, TEAM_PROMPT_MODULES } from './registry';

const PRESET_IDS = ['duo', 'solo', 'trio', 'trio-v2'] as const;

const CATALOGUES: Readonly<Record<string, Readonly<Record<string, RoleIdentity>>>> = {
  duo: TEAM_PROMPT_MODULES.duo.roleIdentity,
  solo: TEAM_PROMPT_MODULES.solo.roleIdentity,
  trio: TEAM_PROMPT_MODULES.trio.roleIdentity,
  'trio-v2': TEAM_PROMPT_MODULES['trio-v2'].roleIdentity,
  custom: CUSTOM_TEAM_ROLE_IDENTITY,
};

describe('per-team role identity catalogues', () => {
  test.each(PRESET_IDS)('%s catalogue keys equal preset membership', (teamId) => {
    expect(Object.keys(TEAM_PROMPT_MODULES[teamId].roleIdentity).sort()).toEqual(
      [...TEAM_PRESETS[teamId].roles].sort()
    );
  });

  test.each(PRESET_IDS)('%s member roles resolve to the team-owned identity', (teamId) => {
    const catalogue = TEAM_PROMPT_MODULES[teamId].roleIdentity as Readonly<
      Record<string, RoleIdentity>
    >;
    for (const role of TEAM_PRESETS[teamId].roles) {
      expect(resolveRoleIdentity({ team: teamId, role })).toBe(catalogue[role]);
    }
  });

  test('no two catalogues share an identity object', () => {
    const names = Object.keys(CATALOGUES);
    let sharedKeyCount = 0;

    for (let left = 0; left < names.length; left += 1) {
      for (let right = left + 1; right < names.length; right += 1) {
        const a = CATALOGUES[names[left]];
        const b = CATALOGUES[names[right]];
        for (const role of Object.keys(a)) {
          if (!Object.prototype.hasOwnProperty.call(b, role)) continue;
          sharedKeyCount += 1;
          expect(a[role], `${names[left]} and ${names[right]} share "${role}"`).not.toBe(b[role]);
        }
      }
    }

    expect(sharedKeyCount).toBeGreaterThan(0);
  });

  test('roles outside a preset catalogue fall back to the legacy catalogue', () => {
    expect(resolveRoleIdentity({ team: 'solo', role: 'builder' })).toBe(
      CUSTOM_TEAM_ROLE_IDENTITY.builder
    );
    expect(resolveRoleIdentity({ team: 'unknown', role: 'architect' })).toBe(
      CUSTOM_TEAM_ROLE_IDENTITY.architect
    );
  });

  test('a legacy room naming prime or refine resolves to the custom identity', () => {
    expect(resolveRoleIdentity({ team: 'unknown', role: 'prime' })).toBe(
      CUSTOM_TEAM_ROLE_IDENTITY.prime
    );
    expect(resolveRoleIdentity({ team: 'unknown', role: 'refine' })).toBe(
      CUSTOM_TEAM_ROLE_IDENTITY.refine
    );
  });

  test('prompt-engineer resolves to each preset catalogue and the legacy catalogue for unknown teams', () => {
    for (const teamId of PRESET_IDS) {
      expect(resolveRoleIdentity({ team: teamId, role: 'prompt-engineer' }).title).toBe(
        'Prompt Engineer'
      );
    }
    expect(resolveRoleIdentity({ team: 'unknown', role: 'prompt-engineer' })).toBe(
      CUSTOM_TEAM_ROLE_IDENTITY['prompt-engineer']
    );
  });

  test('architect describes the advisory classification role in every preset and the custom fallback', () => {
    const description =
      'You are the architect responsible for classifying the task and returning one evidence-backed technical recommendation in an advisory role.';
    for (const teamId of PRESET_IDS) {
      expect(resolveRoleIdentity({ team: teamId, role: 'architect' }).description, teamId).toBe(
        description
      );
    }
    expect(resolveRoleIdentity({ team: 'unknown', role: 'architect' }).description).toBe(
      description
    );
  });

  test('literal titles and descriptions keep their text', () => {
    expect(resolveRoleIdentity({ team: 'trio', role: 'architect' }).title).toBe('Architect');
    expect(resolveRoleIdentity({ team: 'trio', role: 'uiux-engineer' }).title).toBe(
      'UI/UX Engineer'
    );
    expect(resolveRoleIdentity({ team: 'trio', role: 'triage' }).title).toBe('Triage Agent');
  });

  test('roles absent from every catalogue resolve through the shared fallback chain', () => {
    const tester = {
      title: 'Tester',
      description: 'You are the QA role responsible for testing and validation.',
    };
    expect(resolveRoleIdentity({ team: 'unknown', role: 'tester' })).toEqual(tester);
    expect(resolveRoleIdentity({ team: 'duo', role: 'tester' })).toEqual(tester);

    expect(resolveRoleIdentity({ team: 'unknown', role: 'designer' })).toEqual({
      title: 'Designer',
      description: 'You are participating as the designer in this collaborative workflow.',
    });
    expect(resolveRoleIdentity({ team: 'unknown', role: 'Designer' })).toEqual({
      title: 'Designer',
      description: 'You are participating as the Designer in this collaborative workflow.',
    });

    const ephemeral = resolveRoleIdentity({ team: 'unknown', role: 'enhancer' });
    expect(ephemeral.title).toBe('Ephemeral Agent');
    expect(ephemeral.description).toBe(
      'You are an ephemeral team agent. Complete the assigned task using the configured team workflow, then hand off when the task is complete.'
    );
    expect(ephemeral.description).not.toMatch(/enhancer/i);

    const retired = resolveRoleIdentity({ team: 'duo', role: 'game-asset-designer' });
    expect(retired.title).toBe('Ephemeral Agent');
    expect(retired.description).toBe(ephemeral.description);
    expect(retired.description).not.toMatch(/game-asset-designer/i);
  });

  test('role lookup is case-insensitive', () => {
    expect(resolveRoleIdentity({ team: 'trio', role: 'Architect' })).toBe(
      TEAM_PROMPT_MODULES.trio.roleIdentity.architect
    );
  });

  test('prototype keys are not roles', () => {
    const identity = resolveRoleIdentity({ team: 'unknown', role: 'constructor' });
    expect(identity.title).toBe('Constructor');
    expect(identity.description).toBe(
      'You are participating as the constructor in this collaborative workflow.'
    );
  });
});
