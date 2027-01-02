/**
 * Compiled prompt agnosticism guard.
 *
 * Proves the shared prompt sections stay free of team and agent identity after
 * rendering. Every preset team and every authored role renders through the real
 * composers, so the guard observes the bytes a harness receives.
 *
 * Two observable properties define agnosticism:
 * 1. The rendered block is byte-identical for every team and role input under fixed
 *    non-team parameters.
 * 2. The rendered block names no builtin role, preset key, or preset display name.
 *
 * The writing block is the writing standard plus the chatroom id line, role guidance,
 * and class rule the composer appends to it; the segment boundary is proven before
 * any byte is sliced.
 * The session block is the text between the session heading and the getting-started
 * heading of the CLI init prompt.
 *
 * Design: mn7924jbpvan9gw9dqpwxb2trs8kq37f@1 (package 1 of 4).
 */

import {
  TEAM_PRESET_IDS,
  TEAM_PRESETS,
  type TeamPresetId,
} from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import {
  getNativeTokenActivityInProgressNote,
  getTokenActivityInProgressNote,
} from './base/shared/token-activity-note';
import { getRoleClassConstraintSection } from './cli/sections';
import { composeInitPrompt, generateGeneralInstructions, generateRolePrompt } from './generator';
import { getDesignPolicy } from './policies/design';
import { getPerformancePolicy } from './policies/performance';
import { getSecurityPolicy } from './policies/security';
import { getRoleGuidanceSection } from './sections/role-guidance';
import { getSessionVsChatroomTaskSection } from './sections/session-vs-chatroom-task';
import { WRITING_STANDARD } from './sections/writing-standard';
import { buildSelectorContext, getRoleGuidanceFromContext } from './selector-context';
import { getAllTestTeamAgents, getTestTeamAgentRoles } from './teams/test-agent-enumeration';
import { composeSections, type SelectorContext } from './types/sections';

const CHATROOM_ID = 'characterisation-chatroom';
/** The specification of the chatroom id line, independent of the production helper. */
const CHATROOM_ID_LINE = '**Chatroom ID:** `characterisation-chatroom`';
const CONVEX_URL = 'http://127.0.0.1:3210';
const SECTION_SEPARATOR = '\n\n';
const SESSION_HEADING = '## Two-Level Model: Session vs Chatroom Task';
const GETTING_STARTED_HEADING = '## Getting Started';

interface MatrixRow {
  readonly teamId: TeamPresetId;
  readonly role: string;
  readonly includeEphemeral: boolean;
}

/**
 * Every preset and role pair under both lifecycle settings. The rows come from shared role
 * metadata, so the count grows when a roster grows. Do not restate the count here.
 */
const MATRIX_ROWS: readonly MatrixRow[] = TEAM_PRESET_IDS.flatMap((teamId) =>
  [true, false].flatMap((includeEphemeral) =>
    getTestTeamAgentRoles(teamId, { includeEphemeral }).map((role) => ({
      teamId,
      role,
      includeEphemeral,
    }))
  )
);

function rowLabel(row: MatrixRow): string {
  return `${row.teamId}/${row.role}${row.includeEphemeral ? '' : '/permanent-only'}`;
}

function rosterOf(row: MatrixRow): string[] {
  return [...getTestTeamAgentRoles(row.teamId, { includeEphemeral: row.includeEphemeral })];
}

/**
 * The context the composer builds for this row. The role-prompt composer passes no
 * `nativeIntegration`, which behaves exactly like `false` in every guidance renderer.
 */
function selectorContext(row: MatrixRow, nativeIntegration: boolean): SelectorContext {
  const team = TEAM_PRESETS[row.teamId];
  return buildSelectorContext({
    role: row.role,
    teamRoles: rosterOf(row),
    teamId: row.teamId,
    teamName: team.name,
    teamEntryPoint: team.entryPoint,
    convexUrl: CONVEX_URL,
    chatroomId: CHATROOM_ID,
    agentType: 'unset',
    nativeIntegration,
  });
}

function renderRolePrompt(row: MatrixRow): string {
  const team = TEAM_PRESETS[row.teamId];
  const roster = rosterOf(row);
  return generateRolePrompt({
    chatroomId: CHATROOM_ID,
    role: row.role,
    teamId: row.teamId,
    teamName: team.name,
    teamRoles: roster,
    teamEntryPoint: team.entryPoint,
    availableHandoffRoles: [...roster.filter((member) => member !== row.role), 'user'],
    convexUrl: CONVEX_URL,
  });
}

function renderInitSystemPrompt(row: MatrixRow, agentHarness?: 'claude-sdk'): string {
  const team = TEAM_PRESETS[row.teamId];
  return composeInitPrompt({
    chatroomId: CHATROOM_ID,
    role: row.role,
    teamId: row.teamId,
    teamName: team.name,
    teamRoles: rosterOf(row),
    teamEntryPoint: team.entryPoint,
    convexUrl: CONVEX_URL,
    agentType: 'unset',
    agentHarness,
  }).systemPrompt;
}

/**
 * Bytes the role-guidance section appends after the writing standard: the chatroom id
 * line, the guidance, and the class rule.
 */
function expectedGuidanceSuffix(ctx: SelectorContext): string {
  const parts = [
    CHATROOM_ID_LINE,
    getRoleGuidanceFromContext(ctx),
    getRoleClassConstraintSection(ctx.role),
  ].filter(Boolean);
  return parts.length === 0 ? '' : `${SECTION_SEPARATOR}${parts.join(SECTION_SEPARATOR)}`;
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Slice the writing standard out of a compiled prompt after proving the section boundary. */
function extractWritingBlock(compiled: string, ctx: SelectorContext): string {
  const suffix = expectedGuidanceSuffix(ctx);
  expect(getRoleGuidanceSection(ctx).content).toBe(WRITING_STANDARD + suffix);
  expect(suffix).not.toBe('');
  expect(countOccurrences(compiled, CHATROOM_ID_LINE)).toBe(1);
  const start = compiled.indexOf(WRITING_STANDARD);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(compiled.indexOf(WRITING_STANDARD, start + WRITING_STANDARD.length)).toBe(-1);
  expect(compiled.slice(start + WRITING_STANDARD.length).startsWith(suffix)).toBe(true);
  return compiled.slice(start, start + WRITING_STANDARD.length);
}

/** Slice the CLI session section out of a compiled init prompt. */
function extractSessionBlock(compiled: string): string {
  expect(countOccurrences(compiled, SESSION_HEADING)).toBe(1);
  expect(countOccurrences(compiled, GETTING_STARTED_HEADING)).toBe(1);
  const start = compiled.indexOf(SESSION_HEADING);
  const end = compiled.indexOf(GETTING_STARTED_HEADING);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(start).toBeLessThan(end);
  const extracted = compiled.slice(start, end);
  expect(extracted.endsWith(SECTION_SEPARATOR)).toBe(true);
  return extracted.slice(0, extracted.length - SECTION_SEPARATOR.length);
}

/**
 * Every builtin name the invariant blocks must never contain: preset keys, preset
 * display names, and every authored role slug across all teams.
 */
const BUILTIN_NAMES: readonly string[] = [
  ...new Set(
    [
      ...TEAM_PRESET_IDS,
      ...TEAM_PRESET_IDS.map((teamId) => TEAM_PRESETS[teamId].name),
      ...getAllTestTeamAgents().map(({ role }) => role),
    ].map((name) => name.toLowerCase())
  ),
].sort();

const IDENTIFIER_CHAR = '[A-Za-z0-9_-]';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `[A-Za-z0-9_-]` counts as an identifier character, so `soloist` never leaks `solo`. */
const NAME_PATTERNS = BUILTIN_NAMES.map((name) => ({
  name,
  pattern: new RegExp(`(?<!${IDENTIFIER_CHAR})${escapeRegExp(name)}(?!${IDENTIFIER_CHAR})`, 'i'),
}));

function findLeakedNames(text: string): readonly string[] {
  return NAME_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);
}

interface AgnosticResult {
  readonly equal: boolean;
  readonly leakedNames: readonly string[];
}

/** The one checker the matrix and both negative fixtures use. */
function checkAgnostic(blocks: readonly string[]): AgnosticResult {
  const [first = ''] = blocks;
  return {
    equal: blocks.every((block) => block === first),
    leakedNames: [...new Set(blocks.flatMap((block) => findLeakedNames(block)))],
  };
}

const SESSION_GOLDEN = composeSections([getSessionVsChatroomTaskSection()]);

describe('compiled prompt agnosticism across the preset matrix', () => {
  test.each(MATRIX_ROWS.map((row) => [rowLabel(row), row] as const))(
    '%s renders the invariant sections byte-identically and names no builtin',
    (_label, row) => {
      const cliCtx = selectorContext(row, false);
      const nativeCtx = selectorContext(row, true);

      // Each extraction proves the section boundary in its variant: the standard appears once,
      // and the role guidance and class rule follow it exactly. The returned string equals
      // `WRITING_STANDARD` by construction, so equality across rows is structural and cannot
      // fail. The session block below carries the cross-row byte proof.
      extractWritingBlock(renderRolePrompt(row), cliCtx);
      extractWritingBlock(renderInitSystemPrompt(row), cliCtx);
      extractWritingBlock(renderInitSystemPrompt(row, 'claude-sdk'), nativeCtx);

      const sessionBlock = extractSessionBlock(renderInitSystemPrompt(row));

      expect(findLeakedNames(WRITING_STANDARD)).toEqual([]);
      expect(sessionBlock).toBe(SESSION_GOLDEN);
      expect(checkAgnostic([sessionBlock])).toEqual({ equal: true, leakedNames: [] });
    }
  );
});

describe('standalone invariant renderers', () => {
  const INVARIANTS: readonly (readonly [string, string])[] = [
    ['general instructions', generateGeneralInstructions()],
    ['design policy', getDesignPolicy()],
    ['security policy', getSecurityPolicy()],
    ['performance policy', getPerformancePolicy()],
    ['token activity note', getTokenActivityInProgressNote()],
    ['native token activity note', getNativeTokenActivityInProgressNote()],
  ];

  test.each(INVARIANTS)('%s names no builtin role or preset', (_label, text) => {
    expect(text.trim()).not.toBe('');
    expect(findLeakedNames(text)).toEqual([]);
  });
});

describe('the name guard', () => {
  test('matches whole identifiers only, ignoring case', () => {
    expect(findLeakedNames('A subprime or prime-agent note.')).toEqual([]);
    expect(findLeakedNames('A soloist joins the session.')).toEqual([]);
    expect(findLeakedNames('Hand the work to Prime.')).toEqual(['prime']);
    expect(findLeakedNames('This is the Trio v2 team.')).toEqual(['trio', 'trio v2']);
  });
});

describe('negative fixtures', () => {
  const FIXTURE_ROWS: readonly MatrixRow[] = [
    { teamId: 'duo', role: 'planner', includeEphemeral: true },
    { teamId: 'solo', role: 'solo', includeEphemeral: true },
    { teamId: 'trio', role: 'coordinator', includeEphemeral: true },
  ];

  function fixtureBlocks(): string[] {
    return FIXTURE_ROWS.map((row) =>
      extractWritingBlock(renderRolePrompt(row), selectorContext(row, false))
    );
  }

  test('one altered row fails the equality guard and leaks no name', () => {
    const blocks = fixtureBlocks().map((block, index) =>
      index === 1 ? `${block}${SECTION_SEPARATOR}Keep the diff small.` : block
    );

    expect(checkAgnostic(blocks)).toEqual({ equal: false, leakedNames: [] });
  });

  test('a name added to every row passes equality and fails the name guard', () => {
    const blocks = fixtureBlocks().map(
      (block) => `${block}${SECTION_SEPARATOR}Use Trio v2 for this task.`
    );
    const result = checkAgnostic(blocks);

    expect(result.equal).toBe(true);
    expect(result.leakedNames).toContain('trio v2');
    expect(result.leakedNames.length).toBeGreaterThan(0);
  });
});
