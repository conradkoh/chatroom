import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';

import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { AGENT_COMMAND_GROUPS } from './agent-command-groups.js';
import { registerAgentCommands } from './register-agent-commands.js';

/** Builds the root the way `src/index.ts` does: one `chatroom` registration. */
function buildRoot() {
  const root = new Command().name('chatroom');
  registerAgentCommands(root, { maybeRequireAuth: vi.fn().mockResolvedValue(undefined) });
  return root;
}

function subcommandNames(parent: Command): string[] {
  return parent.commands.map((command) => command.name());
}

function findCommand(parent: Command, name: string): Command {
  const found = parent.commands.find((command) => command.name() === name);
  if (!found) throw new Error(`missing command: ${name}`);
  return found;
}

describe('registerAgentCommands', () => {
  const root = buildRoot();

  it('registers every agent command group under chatroom', () => {
    for (const group of AGENT_COMMAND_GROUPS) {
      expect(subcommandNames(root), `chatroom is missing ${group}`).toContain(group);
    }
  });

  it('registers no command group outside the agent group list', () => {
    expect([...subcommandNames(root)].sort()).toEqual([...AGENT_COMMAND_GROUPS].sort());
  });

  it('keeps the root command name and registers no duplicate top-level names', () => {
    expect(root.name()).toBe('chatroom');
    const names = subcommandNames(root);
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps the targeting options on the handoff command', () => {
    const handoff = findCommand(root, 'handoff');
    const longFlags = handoff.options.map((option) => option.long);
    expect(longFlags).toEqual(expect.arrayContaining(['--chatroom-id', '--role', '--next-role']));
  });

  it('registers the static handoff template commands', () => {
    const handoff = findCommand(root, 'handoff');
    expect(subcommandNames(handoff)).toEqual(
      expect.arrayContaining(['view-template', 'list-templates'])
    );
  });

  it('advertises user ingress on the messages group and registers send', () => {
    expect(findCommand(root, 'messages').description()).toBe(
      'Read chatroom history by page, and send user messages'
    );
    expect(subcommandNames(findCommand(root, 'messages'))).toEqual(
      expect.arrayContaining(['pages', 'download', 'send'])
    );
  });

  it('registers the static project stability pyramid command in the document group', () => {
    expect(subcommandNames(findCommand(root, 'document'))).toEqual(
      expect.arrayContaining(['view-template', 'view-project-stability-pyramid'])
    );
  });

  it('prints the canonical pyramid document with exit status zero', () => {
    const cliRoot = path.resolve(__dirname, '../../..');
    const stdout = execFileSync(
      'bun',
      ['run', 'src/index.ts', 'document', 'view-project-stability-pyramid'],
      {
        cwd: cliRoot,
        encoding: 'utf8',
        env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'pyramid-')) },
      }
    );
    const canonical = readFileSync(
      path.resolve(cliRoot, '../../docs/conventions/project-stability-pyramid.md'),
      'utf8'
    );
    expect(stdout).toBe(canonical);
    const positions = ['## 1.', '## 2.', '## 3.', '## 4.'].map((marker) => stdout.indexOf(marker));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});
