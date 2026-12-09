/**
 * Command-group sweep.
 *
 * The enforceable form of "every emission goes through `cliCommand`": it sweeps the
 * source, because rendered prose legitimately contains `chatroom` (for example
 * "the `chatroom backlog` CLI command group").
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { AGENT_COMMAND_GROUPS } from './cli/command-surface';

const PROMPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(PROMPTS_DIR, '../src/domain/usecase/skills/modules');

/**
 * Files whose bytes are the canonical user-facing document, not an emitted
 * prompt. The `chatroom init` section documents literal commands on purpose,
 * and it must stay byte-identical to what the CLI writes into AGENTS.md.
 */
const VERBATIM_DOCUMENTS = new Set([join('cli', 'init', 'section6-template.ts')]);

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

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === '__snapshots__' ? [] : listSourceFiles(path);
    if (!path.endsWith('.ts')) return [];
    if (path.endsWith('.test.ts') || path.endsWith('.spec.ts') || path.endsWith('.d.ts')) return [];
    return [path];
  });
}

describe('command-group sweep — every emission goes through cliCommand', () => {
  const files = [...listSourceFiles(PROMPTS_DIR), ...listSourceFiles(SKILLS_DIR)].filter(
    (file) => !VERBATIM_DOCUMENTS.has(relative(PROMPTS_DIR, file))
  );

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
        for (const match of line.matchAll(/chatroom ([a-z][a-z0-9-]*)/g)) {
          emitted.add(match[1]);
        }
      }
    }
    const unregistered = [...emitted].filter(
      (group) => !(AGENT_COMMAND_GROUPS as readonly string[]).includes(group)
    );
    expect(unregistered).toEqual([]);
  });

  test('the verbatim init section names only registered command groups', () => {
    const section = readFileSync(join(PROMPTS_DIR, 'cli', 'init', 'section6-template.ts'), 'utf8');
    const groups = section
      .split('\n')
      .filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
      .flatMap((line) =>
        [...line.matchAll(/`chatroom ([a-z][a-z0-9-]*)/g)].map((match) => match[1])
      );
    const unregistered = groups.filter(
      (group) => !(AGENT_COMMAND_GROUPS as readonly string[]).includes(group)
    );
    expect(groups.length).toBeGreaterThan(0);
    expect(unregistered).toEqual([]);
  });
});
