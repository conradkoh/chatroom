/**
 * Command-surface parity.
 *
 * The main and breakout renders of one role must differ only in the CLI
 * invocation token (`chatroom` vs `chatroom breakout`). The second block is the
 * enforceable form of "every emission goes through `cliCommand`": it sweeps the
 * source, because rendered prose legitimately contains `chatroom` on both
 * surfaces (for example "the `chatroom backlog` CLI command group").
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { AGENT_COMMAND_GROUPS, type CommandSurface, getCliInvocation } from './cli/command-surface';
import { generateFullCliOutput } from './cli/get-next-task/fullOutput';
import { listHandoffTemplatePairs, renderHandoffTemplate } from './cli/handoff-templates';
import { getConfig } from './config/index';
import { generateHandoffOutput } from './generator';
import { composeRoleGuidance } from './role-guidance';
import {
  CHARACTERISATION_CHATROOM_ID,
  type CharacterisationTeam,
  renderInitSystemPrompt,
  renderRolePrompt,
  rolesUnderCharacterisation,
} from './teams/role-prompt-characterisation';

const PROMPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(PROMPTS_DIR, '../src/domain/usecase/skills/modules');
const PRODUCTION_CONVEX_URL = getConfig().getConvexURL();
const LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';

const GROUP_ALTERNATION = AGENT_COMMAND_GROUPS.join('|');

/** Subcommands that follow a group in a real command (no-flag commands included). */
const KNOWN_SUBCOMMANDS = [
  'view-template',
  'list-templates',
  'publish',
  'read',
  'pages',
  'download',
  'send',
  'add',
  'update',
  'list',
  'history',
  'score',
  'complete',
  'reopen',
  'mark-for-review',
  'export',
  'import',
  'close',
  'delete',
  'activate',
] as const;

/** A command-shaped occurrence: a group followed by flags, or by a known subcommand. */
const COMMAND_SHAPE = new RegExp(
  String.raw`chatroom (?:(?:${GROUP_ALTERNATION}) --|(?:${GROUP_ALTERNATION}) (?:${KNOWN_SUBCOMMANDS.join('|')})\b)`
);

/**
 * The invocation token a breakout render swaps in: a `chatroom` that opens a
 * registered command group. Prose `chatroom` (for example `chatroom message(s)
 * send`) is not followed by a group and so keeps its literal text.
 */
const INVOCATION_TOKEN = new RegExp(
  String.raw`(CHATROOM_CONVEX_URL=\S+ )?chatroom (?=(?:${GROUP_ALTERNATION})\b)`,
  'g'
);

const TEAMS: CharacterisationTeam[] = (['duo', 'solo', 'trio'] as const).map((teamId) => ({
  teamId,
  teamName: TEAM_PRESETS[teamId].name,
  teamRoles: [...TEAM_PRESETS[teamId].roles],
}));

/** Every line in `main` must equal its `breakout` twin, or differ only by the invocation token. */
function assertParity(label: string, render: (surface: CommandSurface) => string): void {
  const main = render('main').split('\n');
  const breakout = render('breakout').split('\n');

  expect(breakout.length, `${label}: line count`).toBe(main.length);

  let differing = 0;
  for (let index = 0; index < main.length; index += 1) {
    const mainLine = main[index];
    const breakoutLine = breakout[index];
    const expected =
      breakoutLine === mainLine
        ? mainLine
        : mainLine.replace(INVOCATION_TOKEN, 'chatroom breakout ');
    expect(
      breakoutLine,
      `${label} — line ${index + 1}\nmain:     ${mainLine}\nbreakout: ${breakoutLine}\nexpected: ${expected}`
    ).toBe(expected);
    if (breakoutLine !== mainLine) differing += 1;
  }

  if (main.some((line) => COMMAND_SHAPE.test(line))) {
    expect(differing, `${label}: no line differs between main and breakout`).toBeGreaterThan(0);
  }
}

describe('command-surface parity — role renders', () => {
  for (const convexUrl of [PRODUCTION_CONVEX_URL, LOCAL_CONVEX_URL]) {
    for (const team of TEAMS) {
      const entryPoint = TEAM_PRESETS[team.teamId as keyof typeof TEAM_PRESETS].entryPoint;

      for (const role of rolesUnderCharacterisation(team)) {
        const base = {
          chatroomId: CHARACTERISATION_CHATROOM_ID,
          role,
          teamId: team.teamId,
          teamName: team.teamName,
          teamRoles: [...team.teamRoles],
          convexUrl,
        };

        test(`${team.teamId}/${role} @${convexUrl} — init prompt (cli)`, () => {
          assertParity(`${team.teamId}/${role} init(cli) @${convexUrl}`, (commandSurface) =>
            renderInitSystemPrompt(team, role, undefined, commandSurface)
          );
        });

        test(`${team.teamId}/${role} @${convexUrl} — init prompt (native)`, () => {
          assertParity(`${team.teamId}/${role} init(native) @${convexUrl}`, (commandSurface) =>
            renderInitSystemPrompt(team, role, 'claude-sdk', commandSurface)
          );
        });

        test(`${team.teamId}/${role} @${convexUrl} — role prompt`, () => {
          assertParity(`${team.teamId}/${role} role prompt @${convexUrl}`, (commandSurface) =>
            renderRolePrompt(team, role, commandSurface)
          );
        });

        for (const agentHarness of [undefined, 'claude-sdk'] as const) {
          test(`${team.teamId}/${role} @${convexUrl} — role guidance (${agentHarness ?? 'cli'})`, () => {
            assertParity(
              `${team.teamId}/${role} guidance(${agentHarness ?? 'cli'}) @${convexUrl}`,
              (commandSurface) =>
                composeRoleGuidance({
                  ...base,
                  agentType: 'unset',
                  agentHarness,
                  commandSurface,
                })
            );
          });
        }

        for (const nativeIntegration of [false, true]) {
          const variant = nativeIntegration ? 'native' : 'cli';

          test(`${team.teamId}/${role} @${convexUrl} — handoff output (${variant})`, () => {
            assertParity(
              `${team.teamId}/${role} handoff(${variant}) @${convexUrl}`,
              (commandSurface) =>
                generateHandoffOutput({
                  role,
                  nextRole: 'user',
                  chatroomId: CHARACTERISATION_CHATROOM_ID,
                  convexUrl,
                  commandSurface,
                  supportsNativeIntegration: nativeIntegration,
                })
            );
          });

          test(`${team.teamId}/${role} @${convexUrl} — task delivery (${variant})`, () => {
            assertParity(
              `${team.teamId}/${role} delivery(${variant}) @${convexUrl}`,
              (commandSurface) =>
                generateFullCliOutput({
                  chatroomId: CHARACTERISATION_CHATROOM_ID,
                  role,
                  teamId: team.teamId,
                  convexUrl,
                  commandSurface,
                  task: { _id: 'parity-task', content: 'Deliver the work.' },
                  message: {
                    _id: 'parity-message',
                    senderRole: 'user',
                    content: 'Deliver the work.',
                  },
                  isEntryPoint: entryPoint === role,
                  availableHandoffTargets: [
                    ...team.teamRoles.filter((member) => member !== role),
                    'user',
                  ],
                  nativeIntegration,
                })
            );
          });
        }

        test(`${team.teamId}/${role} @${convexUrl} — handoff templates`, () => {
          for (const pair of listHandoffTemplatePairs(team.teamId, role)) {
            assertParity(
              `${team.teamId}/${role} template ${pair.fromRole}->${pair.toRole} @${convexUrl}`,
              (commandSurface) =>
                renderHandoffTemplate(pair, {
                  chatroomId: CHARACTERISATION_CHATROOM_ID,
                  cli: getCliInvocation({ surface: commandSurface, convexUrl }),
                  commandSurface,
                  conversationMode: 'code',
                }) ?? ''
            );
          }
        });
      }
    }
  }
});

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === '__snapshots__' ? [] : listSourceFiles(path);
    if (!path.endsWith('.ts')) return [];
    if (path.endsWith('.test.ts') || path.endsWith('.spec.ts') || path.endsWith('.d.ts')) return [];
    return [path];
  });
}

describe('command-surface sweep — every emission goes through cliCommand', () => {
  const files = [...listSourceFiles(PROMPTS_DIR), ...listSourceFiles(SKILLS_DIR)];

  test('no source line emits a command outside cliCommand', () => {
    const offenders: string[] = [];
    for (const file of files) {
      if (file.endsWith('command-surface.ts')) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (/^\s*(?:\*|\/\/|\/\*)/.test(line)) return;
        if (!COMMAND_SHAPE.test(line)) return;
        if (line.includes('cliCommand(')) return;
        offenders.push(`${relative(process.cwd(), file)}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  test('every emitted group is registered in AGENT_COMMAND_GROUPS', () => {
    const emitted = new Set<string>();
    for (const file of files) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!COMMAND_SHAPE.test(line)) continue;
        for (const match of line.matchAll(/chatroom (?:breakout )?([a-z][a-z0-9-]*)/g)) {
          emitted.add(match[1]);
        }
      }
    }
    const unregistered = [...emitted].filter(
      (group) => !(AGENT_COMMAND_GROUPS as readonly string[]).includes(group)
    );
    expect(unregistered).toEqual([]);
  });
});
