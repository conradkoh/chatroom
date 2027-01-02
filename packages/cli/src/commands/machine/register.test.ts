/**
 * `chatroom machine` command-tree tests.
 *
 * `src/index.ts` parses argv at import time, so this module builds its own
 * program and inspects the registered commands. The remediation scan fails when
 * a user-facing message names a `chatroom machine ...` command that the tree
 * does not provide.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Command } from 'commander';
import { describe, expect, it } from 'vitest';

import { registerMachineCommands } from './register.js';
import {
  MACHINE_DAEMON_START_COMMAND,
  MACHINE_RESET_COMMAND,
} from '../../utils/cli-command-formatting.js';

const HERE = dirname(fileURLToPath(import.meta.url));

const REMEDIATION_SOURCES = [
  resolve(HERE, 'reset.ts'),
  resolve(HERE, '../../infrastructure/machine/storage.ts'),
  resolve(HERE, '../auth-status/index.ts'),
  resolve(HERE, '../register-agent/index.ts'),
  resolve(HERE, '../../../../../services/backend/convex/machines.ts'),
];

function buildProgram(): Command {
  const program = new Command();
  program.name('chatroom');
  const machine = program
    .command('machine')
    .description('Machine daemon management for remote agent control');
  registerMachineCommands(machine);
  return program;
}

function daemonCommand(program: Command): Command | undefined {
  const machine = program.commands.find((command) => command.name() === 'machine');
  return machine?.commands.find((command) => command.name() === 'daemon');
}

function optionLongs(command: Command | undefined): string[] {
  return (command?.options ?? []).flatMap((option) =>
    option.long === undefined ? [] : [option.long]
  );
}

function collectCommandPaths(command: Command, prefix = command.name()): string[] {
  const paths = [prefix];
  for (const child of command.commands) {
    paths.push(...collectCommandPaths(child, `${prefix} ${child.name()}`));
  }
  return paths;
}

function namedMachineCommands(): string[] {
  const commands = new Set<string>();
  const pattern = /chatroom machine [a-z][a-z-]*(?: [a-z][a-z-]*)?/g;
  for (const file of REMEDIATION_SOURCES) {
    const text = readFileSync(file, 'utf-8');
    for (const match of text.matchAll(pattern)) {
      commands.add(match[0]);
    }
  }
  return [...commands];
}

describe('registerMachineCommands', () => {
  it('registers reset and the daemon commands', () => {
    const paths = collectCommandPaths(buildProgram());

    expect(paths).toContain('chatroom machine');
    expect(paths).toContain(MACHINE_RESET_COMMAND);
    expect(paths).toContain(MACHINE_DAEMON_START_COMMAND);
    expect(paths).toContain('chatroom machine daemon stop');
    expect(paths).toContain('chatroom machine daemon status');
    expect(paths).toContain('chatroom machine daemon restart');
    expect(paths).toContain('chatroom machine daemon update');
    expect(paths).toContain('chatroom machine daemon supervise');
    expect(paths).toContain('chatroom machine harness status');
  });

  it('keeps the supervise command hidden', () => {
    const supervise = daemonCommand(buildProgram())?.commands.find(
      (command) => command.name() === 'supervise'
    );
    expect(supervise).toBeDefined();
    expect((supervise as unknown as { _hidden: boolean })._hidden).toBe(true);
  });

  it('exposes the life-cycle options on the daemon commands', () => {
    const daemon = daemonCommand(buildProgram());
    const start = daemon?.commands.find((command) => command.name() === 'start');
    const status = daemon?.commands.find((command) => command.name() === 'status');
    const restart = daemon?.commands.find((command) => command.name() === 'restart');
    const update = daemon?.commands.find((command) => command.name() === 'update');

    expect(optionLongs(start)).toEqual(
      expect.arrayContaining(['--owner-user-id', '--background', '--daemon-url', '--format'])
    );
    expect(optionLongs(status)).toEqual(
      expect.arrayContaining(['--format', '--daemon-url', '--owner-user-id'])
    );
    expect(optionLongs(restart)).toEqual(
      expect.arrayContaining(['--owner-user-id', '--daemon-url', '--format'])
    );
    expect(optionLongs(update)).toEqual(
      expect.arrayContaining(['--owner-user-id', '--daemon-url', '--format'])
    );
  });

  it('makes --owner-user-id optional on daemon start', () => {
    const program = buildProgram();
    const machine = program.commands.find((command) => command.name() === 'machine');
    const daemon = machine?.commands.find((command) => command.name() === 'daemon');
    const start = daemon?.commands.find((command) => command.name() === 'start');
    const option = start?.options.find((candidate) => candidate.long === '--owner-user-id');
    expect(option).toBeDefined();
    expect(option?.mandatory).toBeFalsy();
  });

  it('describes reset as the identity reset for the current deployment', () => {
    const program = buildProgram();
    const machine = program.commands.find((command) => command.name() === 'machine');
    const reset = machine?.commands.find((command) => command.name() === 'reset');

    expect(reset?.description()).toBe(
      'Reset the local machine identity for the current deployment'
    );
    expect(reset?.options.map((option) => option.long)).toContain('--yes');
  });

  it('every `chatroom machine ...` command named in a remediation message resolves', () => {
    const paths = new Set(collectCommandPaths(buildProgram()));
    const named = namedMachineCommands();

    expect(named.length).toBeGreaterThan(0);
    for (const command of named) {
      expect(paths.has(command), `Remediation names an unknown command: ${command}`).toBe(true);
    }
  });
});
