import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { AGENT_COMMAND_GROUPS } from './agent-command-groups.js';
import { createBreakoutCommandBinding, createMainCommandBinding } from './command-binding.js';
import { registerAgentCommands } from './register-agent-commands.js';

/** Builds the main root (`chatroom`) and the breakout root (`chatroom breakout`). */
function buildRoots() {
  const main = new Command().name('chatroom');
  registerAgentCommands(
    main,
    createMainCommandBinding({ maybeRequireAuth: vi.fn().mockResolvedValue(undefined), env: {} })
  );

  const breakout = new Command().name('breakout');
  registerAgentCommands(
    breakout,
    createBreakoutCommandBinding({ env: {}, setSessionOverride: vi.fn() })
  );
  return { main, breakout };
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
  const { main, breakout } = buildRoots();

  it('registers every agent command group on both the main and breakout surfaces', () => {
    for (const group of AGENT_COMMAND_GROUPS) {
      expect(subcommandNames(main), `main is missing ${group}`).toContain(group);
      expect(subcommandNames(breakout), `breakout is missing ${group}`).toContain(group);
    }
  });

  it('keeps the root command name and registers no duplicate top-level names', () => {
    expect(main.name()).toBe('chatroom');
    for (const root of [main, breakout]) {
      const names = subcommandNames(root);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('keeps the targeting options on the breakout handoff command', () => {
    const handoff = findCommand(breakout, 'handoff');
    const longFlags = handoff.options.map((option) => option.long);

    expect(longFlags).toEqual(expect.arrayContaining(['--chatroom-id', '--role', '--next-role']));
  });

  it('registers the static handoff template commands on both surfaces', () => {
    for (const root of [main, breakout]) {
      const handoff = findCommand(root, 'handoff');
      expect(subcommandNames(handoff)).toEqual(
        expect.arrayContaining(['view-template', 'list-templates'])
      );
    }
  });

  it('does not advertise user ingress on the breakout messages group', () => {
    expect(findCommand(main, 'messages').description()).toBe(
      'Read chatroom history by page, and send user messages'
    );
    expect(findCommand(breakout, 'messages').description()).toBe('Read chatroom history by page');
  });

  it('gives messages read commands on both surfaces and user ingress only on main', () => {
    const mainMessages = subcommandNames(findCommand(main, 'messages'));
    const breakoutMessages = subcommandNames(findCommand(breakout, 'messages'));

    expect(mainMessages).toEqual(expect.arrayContaining(['pages', 'download', 'send']));
    expect(breakoutMessages).toEqual(expect.arrayContaining(['pages', 'download']));
    expect(breakoutMessages).not.toContain('send');
  });
});
