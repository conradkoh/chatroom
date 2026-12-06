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

  it(`registers no ${'break'}out command group`, () => {
    expect(subcommandNames(root)).not.toContain(['break', 'out'].join(''));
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
});
