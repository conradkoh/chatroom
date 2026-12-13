import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { prepareCredentialPath, prepareGitHubTokenPath } from '../credentials/credential-store.js';
import { credentialPath, githubTokenPath, workspaceDirForChatroom } from '../paths.js';
import { deleteMachine } from './delete-machine.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_ID = 'fleet-1';

function dockerContainer(id: string, labels: Record<string, string>, credentialHostPath?: string) {
  return {
    id,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'running' as const,
    labels,
    ...(credentialHostPath === undefined ? {} : { credentialHostPath }),
  };
}

async function seedRecord(home: string, id: string, credentialId: string): Promise<void> {
  await updateFleetState((state) => {
    state.machines[id] = {
      id,
      type: 'docker',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      recordedState: 'running',
      recordedAt: '2026-01-01T00:00:00.000Z',
      credentialId,
    };
    return state;
  }, home);
}

describe('deleteMachine', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-delete-'));
    await updateFleetState((state) => {
      state.fleetId = FLEET_ID;
      return state;
    }, home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('revokes the credential, removes the Docker container and forgets the record', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('a', fakeFleetLabels(FLEET_ID)));

    const view = await deleteMachine({ runtime, homeDir: home }, { machineId: 'a' });

    expect(view.removed).toBe('docker-container');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});
    await expect(stat(credentialPath('cred-a', home))).rejects.toThrow();
  });

  it('removes the copied chatroom workspace with the machine', async () => {
    await prepareCredentialPath('cred-a', home);
    await updateFleetState((state) => {
      state.machines['a'] = {
        id: 'a',
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
        ephemeralChatroomId: 'chatroom-1',
      };
      return state;
    }, home);
    const workspaceDir = workspaceDirForChatroom('chatroom-1', home);
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(`${workspaceDir}/file.txt`, 'copied\n');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('a', fakeFleetLabels(FLEET_ID)));

    await deleteMachine({ runtime, homeDir: home }, { machineId: 'a' });

    await expect(stat(workspaceDir)).rejects.toThrow();
  });

  it('removes the host GitHub token file recorded for the machine', async () => {
    await prepareCredentialPath('cred-a', home);
    await prepareGitHubTokenPath('gh-a', home);
    await updateFleetState((state) => {
      state.machines['a'] = {
        id: 'a',
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
        githubTokenId: 'gh-a',
      };
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('a', fakeFleetLabels(FLEET_ID)));

    await deleteMachine({ runtime, homeDir: home }, { machineId: 'a' });

    await expect(stat(githubTokenPath('gh-a', home))).rejects.toThrow();
  });

  it('removes a GitHub token at its mount source for an orphan machine', async () => {
    const hostPath = githubTokenPath('orphan-gh', home);
    await prepareGitHubTokenPath('orphan-gh', home);
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      ...dockerContainer('orphan-1', fakeFleetLabels(FLEET_ID)),
      githubTokenHostPath: hostPath,
    });

    await deleteMachine({ runtime, homeDir: home }, { machineId: 'orphan-1' });

    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('cleans a record whose Docker container already vanished and exits as record-only', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');

    const view = await deleteMachine(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { machineId: 'a' }
    );

    expect(view.removed).toBe('record-only');
    expect((await readFleetState(home)).state.machines).toEqual({});
    await expect(stat(credentialPath('cred-a', home))).rejects.toThrow();
  });

  it('accepts the runtime short id and removes the full runtime id', async () => {
    const fullId = '0123456789abcdef0123456789abcdef';
    const shortId = '0123456789ab';
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, fullId, 'cred-a');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer(fullId, fakeFleetLabels(FLEET_ID)));

    const view = await deleteMachine({ runtime, homeDir: home }, { machineId: shortId });

    expect(view.machineId).toBe(shortId);
    expect(view.runtimeId).toBe(fullId);
    expect(runtime.machines.has(fullId)).toBe(false);
    expect((await readFleetState(home)).state.machines).toEqual({});
  });

  it('accepts a unique runtime id prefix and removes the full runtime id', async () => {
    const fullId = '0123456789abcdef0123456789abcdef';
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, fullId, 'cred-a');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer(fullId, fakeFleetLabels(FLEET_ID)));

    const view = await deleteMachine({ runtime, homeDir: home }, { machineId: '012345' });

    expect(view.runtimeId).toBe(fullId);
    expect(runtime.machines.has(fullId)).toBe(false);
  });

  it('rejects an ambiguous prefix before any Docker call', async () => {
    const first = '0123456789abcdef0123456789abcdef';
    const second = '0123456789abfedcba9876543210fe';
    await seedRecord(home, first, 'cred-1');
    await seedRecord(home, second, 'cred-2');
    const runtime = new FakeContainerRuntime();

    const failure = await deleteMachine({ runtime, homeDir: home }, { machineId: '0123' }).catch(
      (error: unknown) => error
    );

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect((failure as Error).message).toBe(
      'More than one ephemeral machine matches 0123. Use a longer id.'
    );
    expect(runtime.events).toEqual([]);
    expect((await readFleetState(home)).state.machines).toHaveProperty(first);
    expect((await readFleetState(home)).state.machines).toHaveProperty(second);
  });

  it('fails with unknown-machine for an id the fleet does not know', async () => {
    const failure = await deleteMachine(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { machineId: 'missing' }
    ).catch((error: unknown) => error);
    expect((failure as { cause: string }).cause).toBe('unknown-machine');
  });

  it('never deletes a Docker container without both fleet labels', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('legacy', { 'dev.chatroom.managed': 'true' }));

    const failure = await deleteMachine({ runtime, homeDir: home }, { machineId: 'legacy' }).catch(
      (error: unknown) => error
    );

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('remove');
    expect(runtime.machines.has('legacy')).toBe(true);
  });

  it('rejects a full id from another fleet scope and leaves its container alone', async () => {
    const otherScopeId = 'aaaabbbbccccddddeeeeffff00001111';
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer(otherScopeId, fakeFleetLabels('another-scope')));
    const deletes: string[] = [];

    const failure = await deleteMachine(
      {
        runtime,
        homeDir: home,
        sync: {
          enqueueDelete: async (machineId) => {
            deletes.push(machineId);
            return { status: 'pending' };
          },
        },
      },
      { machineId: otherScopeId }
    ).catch((error: unknown) => error);

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('remove');
    expect(runtime.machines.has(otherScopeId)).toBe(true);
    expect(deletes).toEqual([]);
  });

  it('rejects the short id of another fleet scope and leaves its container alone', async () => {
    const otherScopeId = 'aaaabbbbccccddddeeeeffff00001111';
    const shortId = 'aaaabbbbcccc';
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer(otherScopeId, fakeFleetLabels('another-scope')));

    const failure = await deleteMachine({ runtime, homeDir: home }, { machineId: shortId }).catch(
      (error: unknown) => error
    );

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('remove');
    expect(runtime.machines.has(otherScopeId)).toBe(true);
  });

  it('removes an orphan machine and the credential at its mount source', async () => {
    const hostPath = credentialPath('orphan-cred', home);
    await prepareCredentialPath('orphan-cred', home);
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('orphan-1', fakeFleetLabels(FLEET_ID), hostPath));

    const view = await deleteMachine({ runtime, homeDir: home }, { machineId: 'orphan-1' });

    expect(view.removed).toBe('docker-container');
    expect(runtime.machines.size).toBe(0);
    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('does not unlink a credential path outside the fleet directory', async () => {
    const outside = join(home, 'outside.token');
    await writeFile(outside, 'do-not-delete');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('orphan-1', fakeFleetLabels(FLEET_ID), outside));

    await deleteMachine({ runtime, homeDir: home }, { machineId: 'orphan-1' });

    expect((await stat(outside)).isFile()).toBe(true);
  });

  it('queues one backend delete after the local record is gone', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, '0123456789abcdef', 'cred-a');
    const runtime = new FakeContainerRuntime();
    runtime.seed(dockerContainer('0123456789abcdef', fakeFleetLabels(FLEET_ID)));

    const deletes: string[] = [];
    const view = await deleteMachine(
      {
        runtime,
        homeDir: home,
        sync: {
          enqueueDelete: async (machineId) => {
            const { state } = await readFleetState(home);
            expect(state.machines).toEqual({});
            deletes.push(machineId);
            return { status: 'pending' };
          },
        },
      },
      { machineId: '0123456789abcdef' }
    );

    expect(view.removed).toBe('docker-container');
    expect(deletes).toEqual([view.machineId]);
  });

  it('queues a backend delete when only a stale record exists', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, '0123456789abcdef', 'cred-a');

    const deletes: string[] = [];
    const view = await deleteMachine(
      {
        runtime: new FakeContainerRuntime(),
        homeDir: home,
        sync: {
          enqueueDelete: async (machineId) => {
            deletes.push(machineId);
            return { status: 'pending' };
          },
        },
      },
      { machineId: '0123456789abcdef' }
    );

    expect(view.removed).toBe('record-only');
    expect(deletes).toEqual([view.machineId]);
  });

  it('reports the backend delete as deleted when the daemon flush completes', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');

    const view = await deleteMachine(
      {
        runtime: new FakeContainerRuntime(),
        homeDir: home,
        sync: {
          enqueueDelete: async () => ({ status: 'deleted' }),
        },
      },
      { machineId: 'a' }
    );

    expect(view.backend).toEqual({ status: 'deleted' });
  });

  it('reports the backend delete as pending when the delete stays in the outbox', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');

    const view = await deleteMachine(
      {
        runtime: new FakeContainerRuntime(),
        homeDir: home,
        sync: {
          enqueueDelete: async () => ({ status: 'pending' }),
        },
      },
      { machineId: 'a' }
    );

    expect(view.backend).toEqual({ status: 'pending' });
  });

  it('reports the backend delete as skipped when no backend session exists', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');

    const view = await deleteMachine(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { machineId: 'a' }
    );

    expect(view.backend).toEqual({ status: 'skipped', reason: 'no backend session' });
  });

  it('still deletes when the backend delete queue fails', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');
    const warnings: string[] = [];

    const view = await deleteMachine(
      {
        runtime: new FakeContainerRuntime(),
        homeDir: home,
        warn: (message) => warnings.push(message),
        sync: {
          enqueueDelete: async () => {
            throw new Error('outbox unavailable');
          },
        },
      },
      { machineId: 'a' }
    );

    expect(view.removed).toBe('record-only');
    expect(view.backend.status).toBe('skipped');
    expect((await readFleetState(home)).state.machines).toEqual({});
    expect(warnings.some((warning) => warning.includes('outbox unavailable'))).toBe(true);
  });
});
