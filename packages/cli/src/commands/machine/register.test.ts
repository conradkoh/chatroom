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
    expect(paths).toContain('chatroom machine harness status');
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
