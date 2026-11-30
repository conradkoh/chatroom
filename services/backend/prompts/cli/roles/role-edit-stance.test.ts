/**
 * Each builtin role's own edit stance, beside the class rule the composer appends.
 *
 * `docs/conventions/agent-role-classes.md` makes the class the single source of the file-edit
 * rule, so the copies in the role bodies and the identity catalogues were removed. Two things
 * must stay true: the composed prompt still carries its own class sentence, and the role keeps
 * the stance only it can state (`agent-role-classes.test.ts` owns the class-sentence count; this
 * guard owns the stance that survives beside it).
 */

import {
  AGENT_ROLE_CLASS_POLICIES,
  AgentRoleClass,
} from '@workspace/shared/domain/agent-role-class';
import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { composeRoleGuidance } from '../../role-guidance';

interface EditStanceRow {
  /** Builtin role whose composed guidance is checked. */
  readonly role: string;
  /** The role's declared class; its policy sentence must render exactly. */
  readonly roleClass: AgentRoleClass;
  /** The stance the role body keeps now that the class rule carries the file-edit prohibition. */
  readonly survives: string;
}

const ROWS: readonly EditStanceRow[] = [
  {
    role: 'architect',
    roleClass: AgentRoleClass.Planning,
    survives: 'you hand back one design and do not implement it or act as the builder',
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
  commandSurface: 'main' as const,
  agentType: 'unset' as const,
};

describe('each builtin role keeps its own edit stance beside its class rule', () => {
  test.each(ROWS)('$role', ({ role, roleClass, survives }) => {
    const guidance = composeRoleGuidance({ ...BASE_INPUT, role });

    expect(guidance).toContain(
      `**Role class constraint:** ${AGENT_ROLE_CLASS_POLICIES[roleClass].fileEditRule}`
    );
    expect(guidance).toContain(survives);
    // Only `work` may keep a file-edit prohibition of its own (the recorded narrowing).
    if (roleClass !== AgentRoleClass.Work) {
      for (const phrase of REMOVED_PHRASES) expect(guidance).not.toContain(phrase);
    }
  });
});

describe('the accepted triage exception is pinned', () => {
  test('triage keeps its regression-test grant and its implementation-file exclusion', () => {
    const guidance = composeRoleGuidance({ ...BASE_INPUT, role: 'triage' });

    expect(guidance).toContain(
      'A focused regression test may be written as evidence. Do not edit implementation files.'
    );
  });
});
