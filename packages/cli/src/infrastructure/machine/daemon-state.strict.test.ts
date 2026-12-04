/**
 * Strict vs best-effort daemon state reads, exercised through the real
 * filesystem adapter and codec on a disposable home directory.
 *
 * Strict mode is what a marked team-switch stop relies on: only ENOENT means
 * empty state. Every other read, parse or shape failure must fail the stop
 * instead of looking like an empty target set, and a failed strict
 * read-modify-write must never replace the original bytes with an empty file.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearAgentPid,
  listAgentEntries,
  loadDaemonState,
  persistAgentPid,
} from './daemon-state.js';

const paths = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  return { home: fs.mkdtempSync(path.join(os.tmpdir(), 'chatroom-state-strict-')) };
});

vi.mock('node:os', () => ({ homedir: () => paths.home }));

const machineId = 'machine-strict';
const stateDir = () => join(paths.home, '.chatroom', 'machines', 'state');
const statePath = () => join(stateDir(), `${machineId}.json`);

function writeState(content: string): void {
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(statePath(), content);
}

function validState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '1',
    machineId,
    updatedAt: new Date().toISOString(),
    agents: {
      [`room-1/builder`]: {
        pid: 123,
        harness: 'opencode-sdk',
        startedAt: new Date().toISOString(),
      },
    },
    ...overrides,
  };
}

describe('daemon state strict reads', () => {
  beforeEach(() => {
    rmSync(stateDir(), { recursive: true, force: true });
  });

  afterAll(() => {
    if (paths.home) rmSync(paths.home, { recursive: true, force: true });
  });

  it('returns empty state for ENOENT in both modes', async () => {
    expect(await loadDaemonState(machineId)).toBeNull();
    expect(await loadDaemonState(machineId, { failureMode: 'strict' })).toBeNull();
    expect(await listAgentEntries(machineId, { failureMode: 'strict' })).toEqual([]);
  });

  it('treats a non-ENOENT read failure as empty only in best-effort mode', async () => {
    // A directory at the file path produces EISDIR, not ENOENT.
    mkdirSync(statePath(), { recursive: true });
    expect(await loadDaemonState(machineId)).toBeNull();
    expect(await listAgentEntries(machineId)).toEqual([]);
    await expect(loadDaemonState(machineId, { failureMode: 'strict' })).rejects.toThrow(
      /Invalid daemon state/
    );
    await expect(listAgentEntries(machineId, { failureMode: 'strict' })).rejects.toThrow(
      /Invalid daemon state/
    );
  });

  it('treats raw malformed bytes as empty only in best-effort mode', async () => {
    writeState('{not json');
    expect(await loadDaemonState(machineId)).toBeNull();
    await expect(loadDaemonState(machineId, { failureMode: 'strict' })).rejects.toThrow(
      /malformed JSON/
    );
  });

  it('rejects an invalid manifest in strict mode', async () => {
    for (const content of [
      validState({ version: '2' }),
      validState({ machineId: 'other-machine' }),
      validState({ agents: [] }),
      validState({
        agents: { 'room-1/builder': { pid: 0, harness: 'opencode-sdk', startedAt: '' } },
      }),
      validState({
        agents: { 'room-1/builder': { pid: 1, harness: 'unknown-harness', startedAt: '' } },
      }),
      validState({ agents: { 'no-slash': { pid: 1, harness: 'opencode-sdk', startedAt: '' } } }),
    ]) {
      writeState(JSON.stringify(content));
      await expect(loadDaemonState(machineId, { failureMode: 'strict' })).rejects.toThrow(
        /Invalid daemon state/
      );
    }
  });

  it('rejects a workspace suffix that disagrees with the stored directory', async () => {
    writeState(
      JSON.stringify(
        validState({
          agents: {
            [`room-1/builder/${encodeURIComponent('/workspace/a')}`]: {
              pid: 5,
              harness: 'opencode-sdk',
              startedAt: '',
              workingDir: '/workspace/b',
            },
          },
        })
      )
    );
    await expect(listAgentEntries(machineId, { failureMode: 'strict' })).rejects.toThrow(
      /disagrees/
    );
  });

  it('returns decoded entries for a valid manifest', async () => {
    const workingDir = '/workspace/a';
    writeState(
      JSON.stringify(
        validState({
          agents: {
            [`room-1/builder/${encodeURIComponent(workingDir)}`]: {
              pid: 5,
              harness: 'opencode-sdk',
              startedAt: '',
              workingDir,
            },
          },
        })
      )
    );
    expect(await listAgentEntries(machineId, { failureMode: 'strict' })).toEqual([
      {
        chatroomId: 'room-1',
        role: 'builder',
        entry: expect.objectContaining({ pid: 5, workingDir }),
      },
    ]);
  });

  it('a failed strict read-modify-write preserves the original bytes', async () => {
    writeState('{not json');
    const before = readFileSync(statePath(), 'utf-8');
    await expect(
      persistAgentPid(machineId, 'room-1', 'builder', 9, 'opencode-sdk')
    ).rejects.toThrow(/Invalid daemon state/);
    await expect(clearAgentPid(machineId, 'room-1', 'builder')).rejects.toThrow(
      /Invalid daemon state/
    );
    expect(readFileSync(statePath(), 'utf-8')).toBe(before);
  });

  it('serializes concurrent writes without losing either update', async () => {
    await Promise.all([
      persistAgentPid(machineId, 'room-1', 'builder', 1, 'opencode-sdk'),
      persistAgentPid(machineId, 'room-1', 'planner', 2, 'opencode-sdk'),
    ]);
    const entries = await listAgentEntries(machineId, { failureMode: 'strict' });
    expect(entries.map((entry) => entry.role).sort()).toEqual(['builder', 'planner']);
  });
});
