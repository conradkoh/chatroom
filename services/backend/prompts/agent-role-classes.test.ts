/**
 * Role-class audit: the shared class table, the rendered prompts and the guidelines document
 * cannot drift (C2–C6 of docs/conventions/agent-role-classes.md).
 *
 * Renders through the public composers, so a prompt variant that loses (or doubles) its class
 * rule fails here, not in a hand-written expectation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGENT_ROLE_DEFINITIONS,
  getAgentRoleClass,
  isBuiltinAgentRole,
} from '@workspace/shared/domain/agent-role';
import {
  AGENT_ROLE_CLASSES,
  AGENT_ROLE_CLASS_POLICIES,
  AgentRoleClass,
} from '@workspace/shared/domain/agent-role-class';
import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { composeRoleGuidance } from './role-guidance';
import {
  renderInitSystemPrompt,
  rolesUnderCharacterisation,
  type CharacterisationTeam,
} from './teams/role-prompt-characterisation';
import {
  DOCUMENT_AUTHORS,
  DOCUMENT_KINDS,
  PLAN_AUTHOR_ROLE,
} from '../src/domain/entities/document';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GUIDELINES_DOC = path.join(REPO_ROOT, 'docs/conventions/agent-role-classes.md');
const TABLE_START = '<!-- role-classes:start -->';
const TABLE_END = '<!-- role-classes:end -->';

/** Every preset team plus the unknown/custom team, so unclassified roles are rendered too. */
const TEAMS: readonly CharacterisationTeam[] = [
  { teamId: 'duo', teamName: TEAM_PRESETS.duo.name, teamRoles: [...TEAM_PRESETS.duo.roles] },
  { teamId: 'solo', teamName: TEAM_PRESETS.solo.name, teamRoles: [...TEAM_PRESETS.solo.roles] },
  { teamId: 'trio', teamName: TEAM_PRESETS.trio.name, teamRoles: [...TEAM_PRESETS.trio.roles] },
  {
    teamId: 'trio-v2',
    teamName: TEAM_PRESETS['trio-v2'].name,
    teamRoles: [...TEAM_PRESETS['trio-v2'].roles],
  },
  {
    teamId: 'characterisation-custom-team',
    teamName: 'Custom Team',
    teamRoles: ['tester', 'architect', 'builder', 'specifier'],
  },
];

const ALL_RULES = AGENT_ROLE_CLASSES.map(
  (roleClass) => AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule
);

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

interface ClassTableRow {
  readonly class: string;
  readonly roles: readonly string[];
  readonly fileEdits: string;
  readonly documentKinds: readonly string[];
}

function parseClassTable(text: string): readonly ClassTableRow[] {
  const start = text.indexOf(TABLE_START);
  const end = text.indexOf(TABLE_END);
  if (start < 0 || end < start) {
    throw new Error(
      `docs/conventions/agent-role-classes.md must contain ${TABLE_START} and ${TABLE_END} with the class table between them`
    );
  }
  const rows: ClassTableRow[] = [];
  for (const rawLine of text.slice(start + TABLE_START.length, end).split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    if (/^\|\s*class\s*\|/i.test(line)) continue;
    if (/^\|[\s:|-]+\|$/.test(line)) continue;
    const cells = line
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim().replace(/`/g, ''));
    const [roleClass, roles, fileEdits, documentKinds] = cells;
    if (!roleClass || !roles || !fileEdits || !documentKinds) {
      throw new Error(`Unreadable class-table row: "${line}"`);
    }
    rows.push({
      class: roleClass,
      roles: roles
        .split(',')
        .map((role) => role.trim())
        .filter(Boolean)
        .sort(),
      fileEdits,
      documentKinds: documentKinds
        .split(',')
        .map((kind) => kind.trim())
        .filter(Boolean),
    });
  }
  return rows;
}

describe('agent role class policy', () => {
  test('only work permits file edits', () => {
    expect(Object.keys(AGENT_ROLE_CLASS_POLICIES).sort()).toEqual([...AGENT_ROLE_CLASSES].sort());
    for (const roleClass of AGENT_ROLE_CLASSES) {
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEdits).toBe(
        roleClass === AgentRoleClass.Work ? 'allowed' : 'forbidden'
      );
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule).toContain(roleClass);
    }
  });

  test.each(AGENT_ROLE_CLASSES)('%s carries the exact class sentence', (roleClass) => {
    const expected: Record<AgentRoleClass, string> = {
      coordination:
        'Role class: coordination. Editing repository files is forbidden for this role class.',
      exploration:
        'Role class: exploration. Editing repository files is forbidden for this role class.',
      planning: 'Role class: planning. Editing repository files is forbidden for this role class.',
      review: 'Role class: review. Editing repository files is forbidden for this role class.',
      work: 'Role class: work. Editing repository files is permitted for this role class.',
    };
    expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule).toBe(expected[roleClass]);
  });
});

describe('rendered role prompts carry their own class rule exactly once', () => {
  for (const team of TEAMS) {
    for (const role of rolesUnderCharacterisation(team)) {
      test.each([undefined, 'claude-sdk'] as const)(
        `${team.teamId}/${role} init prompt (%s harness)`,
        (agentHarness) => {
          const prompt = renderInitSystemPrompt(team, role, agentHarness);
          if (!isBuiltinAgentRole(role)) {
            for (const rule of ALL_RULES) expect(prompt).not.toContain(rule);
            return;
          }
          const ownRule =
            AGENT_ROLE_CLASS_POLICIES[AGENT_ROLE_DEFINITIONS[role].roleClass].fileEditRule;
          expect(countOccurrences(prompt, ownRule)).toBe(1);
          for (const rule of ALL_RULES) {
            if (rule === ownRule) continue;
            expect(prompt).not.toContain(rule);
          }
        }
      );
    }
  }
});

describe('document authorship stays inside the class ceiling', () => {
  test('every document author has a class that lists the kind', () => {
    for (const kind of DOCUMENT_KINDS) {
      const declared = DOCUMENT_AUTHORS[kind];
      const authors = declared.includes('*') ? Object.keys(AGENT_ROLE_DEFINITIONS) : declared;
      expect(authors.length).toBeGreaterThan(0);
      for (const author of authors) {
        const roleClass = getAgentRoleClass(author);
        if (!roleClass) {
          throw new Error(`document kind "${kind}" has author "${author}" with no role class`);
        }
        expect(AGENT_ROLE_CLASS_POLICIES[roleClass].documentKinds).toContain(kind);
      }
    }
  });

  test('the plan author is a planning role', () => {
    expect(getAgentRoleClass(PLAN_AUTHOR_ROLE)).toBe(AgentRoleClass.Planning);
  });
});

describe('the guidelines document equals the code', () => {
  test('every class row matches the shared table', () => {
    const expected = AGENT_ROLE_CLASSES.map((roleClass) => ({
      class: roleClass,
      roles: Object.keys(AGENT_ROLE_DEFINITIONS)
        .filter((role) => getAgentRoleClass(role) === roleClass)
        .sort(),
      fileEdits: AGENT_ROLE_CLASS_POLICIES[roleClass].fileEdits,
      documentKinds: [...AGENT_ROLE_CLASS_POLICIES[roleClass].documentKinds],
    }));
    expect(parseClassTable(fs.readFileSync(GUIDELINES_DOC, 'utf8'))).toEqual(expected);
  });
});

/** The `get-role-guidance` surface: `prompts.webapp.getRoleGuidance` / CLI `get-role-guidance`. */
describe('composed role guidance carries its class rule exactly once', () => {
  const baseInput = {
    chatroomId: 'class-audit-room',
    teamId: 'duo' as const,
    teamName: TEAM_PRESETS.duo.name,
    teamRoles: [...TEAM_PRESETS.duo.roles],
    convexUrl: 'http://127.0.0.1:3210',
    agentType: 'unset' as const,
  };

  for (const role of [...Object.keys(AGENT_ROLE_DEFINITIONS), 'tester']) {
    for (const agentHarness of [undefined, 'claude-sdk'] as const) {
      test(`${role} guidance (${agentHarness ?? 'cli'}) carries its class rule once`, () => {
        const guidance = composeRoleGuidance({ ...baseInput, role, agentHarness });
        const roleClass = getAgentRoleClass(role);
        if (!roleClass) {
          for (const rule of ALL_RULES) expect(guidance).not.toContain(rule);
          return;
        }
        const ownRule = AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule;
        expect(countOccurrences(guidance, ownRule)).toBe(1);
        expect(guidance).toContain(`**Role class constraint:** ${ownRule}`);
        for (const rule of ALL_RULES) {
          if (rule === ownRule) continue;
          expect(guidance).not.toContain(rule);
        }
      });
    }
  }
});
