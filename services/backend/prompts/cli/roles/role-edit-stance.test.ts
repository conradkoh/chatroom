/**
 * Each builtin role's own edit stance, and how it resolves against the class rule the composer
 * appends.
 *
 * `docs/conventions/agent-role-classes.md` makes the class the single source of the file-edit
 * rule, so the copies in the role bodies and the identity catalogues were removed. The class rule is
 * the last line of the guidance, so a role whose own stance limits it must carry its tiebreaker in
 * that same line: `fileEditCeilingNote` from the class policy (`work`) and `fileEditException` from
 * the role metadata (`triage`). This guard proves resolution, not coexistence; the class-sentence
 * count belongs to `agent-role-classes.test.ts`.
 */

import {
  getAgentRoleClass,
  getAgentRoleFileEditException,
  AGENT_ROLE_DEFINITIONS,
} from '@workspace/shared/domain/agent-role';
import {
  AGENT_ROLE_CLASSES,
  AGENT_ROLE_CLASS_POLICIES,
  AgentRoleClass,
} from '@workspace/shared/domain/agent-role-class';
import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { composeRoleGuidance } from '../../role-guidance';

interface EditStanceRow {
  /** Builtin role whose composed guidance is checked. */
  readonly role: string;
  /** Team preset that authors the role's surviving stance; defaults to duo. */
  readonly teamId?: keyof typeof TEAM_PRESETS;
  /** The role's declared class; its policy sentence must render exactly. */
  readonly roleClass: AgentRoleClass;
  /** The stance the role body keeps now that the class rule carries the file-edit prohibition. */
  readonly survives: string;
}

const ROWS: readonly EditStanceRow[] = [
  {
    role: 'architect',
    roleClass: AgentRoleClass.Planning,
    survives: 'Your work is advisory. Hand back one recommendation and stop.',
  },
  {
    role: 'product-manager',
    roleClass: AgentRoleClass.Planning,
    survives: 'You are read-only: you inspect code and docs, and you never build or implement',
  },
  {
    role: 'researcher',
    roleClass: AgentRoleClass.Exploration,
    survives: 'you do not implement code or act as the builder',
  },
  {
    role: 'triage',
    roleClass: AgentRoleClass.Exploration,
    survives: 'you diagnose and do not implement the fix',
  },
  {
    role: 'reviewer',
    roleClass: AgentRoleClass.Review,
    survives: 'you do not implement fixes or act as the builder',
  },
  {
    role: 'verifier',
    roleClass: AgentRoleClass.Review,
    survives: 'you do not produce or change the deliverable yourself, run builds or linters',
  },
  {
    role: 'uiux-engineer',
    roleClass: AgentRoleClass.Planning,
    survives: 'Do not implement the design or act as the builder',
  },
  {
    role: 'prompt-engineer',
    roleClass: AgentRoleClass.Work,
    survives: 'do not edit files, run builds, tests, or snapshot updates, publish plans',
  },
  {
    role: 'game-asset-designer',
    roleClass: AgentRoleClass.Work,
    survives: 'do not implement application logic outside the asset-integration paths',
  },
  {
    role: 'coordinator',
    teamId: 'trio-v2',
    roleClass: AgentRoleClass.Work,
    survives: 'Make small edits yourself without a `prime` handoff.',
  },
];

/** The duplicated file-edit phrases this change removed from every non-`work` role body. */
const REMOVED_PHRASES = [
  'do not edit files',
  'never edit repository files',
  'do not edit implementation files or implement the fix',
  'edit files, or act as the builder',
  'implement code yourself',
] as const;

const BASE_INPUT = {
  chatroomId: 'role-edit-stance-room',
  teamId: 'duo',
  teamName: TEAM_PRESETS.duo.name,
  teamRoles: [...TEAM_PRESETS.duo.roles],
  convexUrl: 'http://127.0.0.1:3210',
  agentType: 'unset' as const,
};

describe("each builtin role's edit stance resolves against its class rule", () => {
  test.each(ROWS)('$role', ({ role, roleClass, survives, teamId = 'duo' }) => {
    const teamPreset = TEAM_PRESETS[teamId];
    const guidance = composeRoleGuidance({
      ...BASE_INPUT,
      role,
      teamId,
      teamName: teamPreset.name,
      teamRoles: [...teamPreset.roles],
    });
    const policy = AGENT_ROLE_CLASS_POLICIES[roleClass];

    expect(guidance).toContain(`**Role class constraint:** ${policy.fileEditRule}`);
    expect(guidance).toContain(survives);
    // The class statement is the last line of the guidance, so the stance it limits comes before it
    // and any tiebreaker has to belong to that same line.
    expect(guidance.indexOf(policy.fileEditRule)).toBeGreaterThan(guidance.indexOf(survives));

    if (roleClass === AgentRoleClass.Work) {
      // A ceiling states its tiebreaker: a narrowed role must never end on two flat statements.
      expect(policy.fileEditCeilingNote).not.toBe('');
      expect(guidance).toContain(`${policy.fileEditRule} ${policy.fileEditCeilingNote}`);
    } else {
      // A ceiling note on a class that needs none is a finding, not a wording choice.
      expect(policy.fileEditCeilingNote).toBe('');
    }

    // Only `work` may keep a file-edit prohibition of its own (the recorded narrowing).
    if (roleClass !== AgentRoleClass.Work) {
      for (const phrase of REMOVED_PHRASES) expect(guidance).not.toContain(phrase);
    }
  });
});

describe('the work class carries its ceiling note into every work role', () => {
  const WORK_ROLES = Object.keys(AGENT_ROLE_DEFINITIONS).filter(
    (role) => getAgentRoleClass(role) === AgentRoleClass.Work
  );

  test('the ceiling note is the pinned sentence', () => {
    expect(AGENT_ROLE_CLASS_POLICIES[AgentRoleClass.Work].fileEditCeilingNote).toBe(
      'Your own role guidance may be stricter; where it is, follow it.'
    );
  });

  test.each(WORK_ROLES)('%s renders the note directly after the class rule', (role) => {
    const guidance = composeRoleGuidance({ ...BASE_INPUT, role });
    expect(guidance).toContain(
      `${AGENT_ROLE_CLASS_POLICIES[AgentRoleClass.Work].fileEditRule} ${AGENT_ROLE_CLASS_POLICIES[AgentRoleClass.Work].fileEditCeilingNote}`
    );
  });

  test('no class other than work declares a ceiling note', () => {
    for (const roleClass of AGENT_ROLE_CLASSES) {
      if (roleClass === AgentRoleClass.Work) continue;
      expect(AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditCeilingNote).toBe('');
    }
  });
});

describe('the triage exception renders with its class rule', () => {
  const explorationRule = AGENT_ROLE_CLASS_POLICIES[AgentRoleClass.Exploration].fileEditRule;

  test('triage keeps its grant and carries it as a declared exception', () => {
    const guidance = composeRoleGuidance({ ...BASE_INPUT, role: 'triage' });

    expect(guidance).toContain(
      'A focused regression test may be written as evidence. Do not edit implementation files.'
    );
    expect(guidance).toContain(`${explorationRule} ${getAgentRoleFileEditException('triage')}`);
    expect(guidance.indexOf(getAgentRoleFileEditException('triage'))).toBeGreaterThan(
      guidance.indexOf(explorationRule)
    );
  });

  test('researcher shares the class and carries no exception', () => {
    const guidance = composeRoleGuidance({ ...BASE_INPUT, role: 'researcher' });

    expect(getAgentRoleFileEditException('researcher')).toBe('');
    expect(guidance).toContain(explorationRule);
    expect(guidance).not.toContain('regression test your own guidance permits');
  });

  test('triage is the only role that declares an edit exception', () => {
    expect(
      Object.keys(AGENT_ROLE_DEFINITIONS).filter(
        (role) => getAgentRoleFileEditException(role) !== ''
      )
    ).toEqual(['triage']);
  });
});
