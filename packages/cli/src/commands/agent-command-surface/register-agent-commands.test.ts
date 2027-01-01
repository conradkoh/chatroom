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

/** Numbered section markers of the canonical pyramid document, in document order. */
const PYRAMID_SECTION_MARKERS = ['## 1.', '## 2.', '## 3.', '## 4.'] as const;

/**
 * Index of each marker inside `text`, in marker order.
 * Fails when a marker is absent: `indexOf` returns -1, which sorts to the front and
 * would let an order comparison pass with the marker missing.
 */
function markerIndexes(text: string, markers: readonly string[]): number[] {
  const indexes = markers.map((marker) => text.indexOf(marker));
  for (const index of indexes) expect(index).toBeGreaterThan(-1);
  return indexes;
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

  it('requires both chatroom targeting options on the complete command', () => {
    const complete = findCommand(root, 'complete');
    expect(
      complete.options.filter((option) => option.mandatory).map((option) => option.long)
    ).toEqual(['--chatroom-id', '--role']);
  });

  it('registers the handoff template commands', () => {
    const handoff = findCommand(root, 'handoff');
    expect(subcommandNames(handoff)).toEqual(
      expect.arrayContaining(['view-template', 'list-templates'])
    );
  });

  it('advertises user ingress on the messages group and registers the session surface', () => {
    expect(findCommand(root, 'messages').description()).toBe(
      'Read chatroom history by conversation session, and send user messages'
    );
    expect(subcommandNames(findCommand(root, 'messages'))).toEqual([
      'sessions',
      'download',
      'download-complete',
      'send',
    ]);
  });

  it('requires explicit complete selection without a message cap', () => {
    const complete = findCommand(findCommand(root, 'messages'), 'download-complete');
    expect(
      complete.options.filter((option) => option.mandatory).map((option) => option.long)
    ).toEqual(['--chatroom-id', '--role', '--session-id']);
    expect(complete.options.map((option) => option.long)).not.toContain('--max-messages');
    const bounded = findCommand(findCommand(root, 'messages'), 'download');
    expect(bounded.options.map((option) => option.long)).toContain('--max-messages');
  });

  it('registers no page command or page selector on the messages group', () => {
    const messages = findCommand(root, 'messages');
    const flags = messages.commands.flatMap((command) =>
      command.options.map((option) => option.long)
    );
    expect(subcommandNames(messages)).not.toContain('pages');
    expect(flags).not.toContain('--page-id');
    expect(flags).toEqual(expect.arrayContaining(['--session-id', '--max-messages']));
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
    const positions = markerIndexes(stdout, PYRAMID_SECTION_MARKERS);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('fails the section presence guard when the first section is missing', () => {
    const withoutFirstSection = '## 2. B\n\n## 3. C\n\n## 4. D\n';

    expect(() => markerIndexes(withoutFirstSection, PYRAMID_SECTION_MARKERS)).toThrow();
  });
});
