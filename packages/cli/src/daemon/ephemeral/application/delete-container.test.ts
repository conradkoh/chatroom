import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { prepareCredentialPath } from '../credentials/credential-store.js';
import { credentialPath } from '../paths.js';
import { deleteContainer } from './delete-container.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_LABELS = { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' };

function container(id: string, labels: Record<string, string>, credentialHostPath?: string) {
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
    state.containers[id] = {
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

describe('deleteContainer', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-delete-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('revokes the credential, removes the container and forgets the record', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');
    const runtime = new FakeContainerRuntime();
    runtime.seed(container('a', FLEET_LABELS));

    const view = await deleteContainer({ runtime, homeDir: home }, { containerId: 'a' });

    expect(view.removed).toBe('container');
    expect(runtime.events).toContain('remove');
    expect(runtime.containers.size).toBe(0);
    expect((await readFleetState(home)).state.containers).toEqual({});
    await expect(stat(credentialPath('cred-a', home))).rejects.toThrow();
  });

  it('cleans a record whose container already vanished and exits as record-only', async () => {
    await prepareCredentialPath('cred-a', home);
    await seedRecord(home, 'a', 'cred-a');

    const view = await deleteContainer(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { containerId: 'a' }
    );

    expect(view.removed).toBe('record-only');
    expect((await readFleetState(home)).state.containers).toEqual({});
    await expect(stat(credentialPath('cred-a', home))).rejects.toThrow();
  });

  it('fails with unknown-container for an id the fleet does not know', async () => {
    const failure = await deleteContainer(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { containerId: 'missing' }
    ).catch((error: unknown) => error);
    expect((failure as { cause: string }).cause).toBe('unknown-container');
  });

  it('never deletes a container without both fleet labels', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed(container('legacy', { 'dev.chatroom.managed': 'true' }));

    const failure = await deleteContainer(
      { runtime, homeDir: home },
      { containerId: 'legacy' }
    ).catch((error: unknown) => error);

    expect((failure as { cause: string }).cause).toBe('unknown-container');
    expect(runtime.events).not.toContain('remove');
    expect(runtime.containers.has('legacy')).toBe(true);
  });

  it('removes an orphan container and the credential at its mount source', async () => {
    const hostPath = credentialPath('orphan-cred', home);
    await prepareCredentialPath('orphan-cred', home);
    const runtime = new FakeContainerRuntime();
    runtime.seed(container('orphan-1', FLEET_LABELS, hostPath));

    const view = await deleteContainer({ runtime, homeDir: home }, { containerId: 'orphan-1' });

    expect(view.removed).toBe('container');
    expect(runtime.containers.size).toBe(0);
    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('does not unlink a credential path outside the fleet directory', async () => {
    const outside = join(home, 'outside.token');
    await writeFile(outside, 'do-not-delete');
    const runtime = new FakeContainerRuntime();
    runtime.seed(container('orphan-1', FLEET_LABELS, outside));

    await deleteContainer({ runtime, homeDir: home }, { containerId: 'orphan-1' });

    expect((await stat(outside)).isFile()).toBe(true);
  });
});
