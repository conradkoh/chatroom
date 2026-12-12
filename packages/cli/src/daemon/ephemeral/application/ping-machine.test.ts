import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { prepareCredentialPath, writePreparedCredential } from '../credentials/credential-store.js';
import { credentialPath } from '../paths.js';
import { pingMachine } from './ping-machine.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_ID = 'fleet-1';

function runtimeMachine(id: string, status: 'running' | 'exited', credentialHostPath?: string) {
  return {
    id,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    status,
    labels: fakeFleetLabels(FLEET_ID),
    ...(credentialHostPath === undefined ? {} : { credentialHostPath }),
  };
}

describe('pingMachine', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-ping-'));
    await updateFleetState((state) => {
      state.fleetId = FLEET_ID;
      return state;
    }, home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('returns the in-machine version and the round trip', async () => {
    await prepareCredentialPath('cred-a', home);
    const credential = await writePreparedCredential('cred-a', home);
    await updateFleetState((state) => {
      state.machines['a'] = {
        id: 'a',
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);

    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `warning\n${JSON.stringify({ v: 1, credential, version: '9.9.9', pong: true })}\n`,
        stderr: '',
      }),
    });
    runtime.seed(runtimeMachine('a', 'running'));

    let tick = 0;
    const view = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }, () => {
      tick += 17;
      return tick;
    });

    expect(view.version).toBe('9.9.9');
    expect(view.rttMs).toBe(17);
    expect(view.versionMismatch).toBe(true);
    expect(view.machineId).toBe('a');
  });

  it('accepts the runtime short id and probes the full runtime id', async () => {
    const fullId = '0123456789abcdef0123456789abcdef';
    const shortId = '0123456789ab';
    await prepareCredentialPath('cred-a', home);
    const credential = await writePreparedCredential('cred-a', home);
    await updateFleetState((state) => {
      state.machines[fullId] = {
        id: fullId,
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential, version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });
    runtime.seed(runtimeMachine(fullId, 'running'));

    const view = await pingMachine({ runtime, homeDir: home }, { machineId: shortId });

    expect(view.machineId).toBe(shortId);
    expect(view.runtimeId).toBe(fullId);
    expect(view.version).toBe('1.0.0');
  });

  it('accepts a unique runtime id prefix and probes the full runtime id', async () => {
    const fullId = '0123456789abcdef0123456789abcdef';
    await prepareCredentialPath('cred-a', home);
    const credential = await writePreparedCredential('cred-a', home);
    await updateFleetState((state) => {
      state.machines[fullId] = {
        id: fullId,
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential, version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });
    runtime.seed(runtimeMachine(fullId, 'running'));

    const view = await pingMachine({ runtime, homeDir: home }, { machineId: '012345' });

    expect(view.runtimeId).toBe(fullId);
  });

  it('rejects an ambiguous prefix before any Docker call', async () => {
    const first = '0123456789abcdef0123456789abcdef';
    const second = '0123456789abfedcba9876543210fe';
    await updateFleetState((state) => {
      for (const id of [first, second]) {
        state.machines[id] = {
          id,
          type: 'docker',
          image: IMAGE,
          createdAt: '2026-01-01T00:00:00.000Z',
          recordedState: 'running',
          recordedAt: '2026-01-01T00:00:00.000Z',
          credentialId: `credential-${id}`,
        };
      }
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();

    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: '0123' }).catch(
      (error: unknown) => error
    );

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect((failure as Error).message).toContain('More than one ephemeral machine matches');
    expect(runtime.events).toEqual([]);
  });

  it('fails with unknown-machine when the machine does not exist', async () => {
    const failure = await pingMachine(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { machineId: 'missing' }
    ).catch((error: unknown) => error);
    expect((failure as { cause: string }).cause).toBe('unknown-machine');
  });

  it('fails with unknown-machine when the Docker container lacks the fleet labels', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      ...runtimeMachine('a', 'running'),
      labels: { 'dev.chatroom.managed': 'true' },
    });

    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('execProbe');
  });

  it('rejects a full id from another fleet scope without probing it', async () => {
    const otherScopeId = 'aaaabbbbccccddddeeeeffff00001111';
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      ...runtimeMachine(otherScopeId, 'running'),
      labels: fakeFleetLabels('another-scope'),
    });

    const failure = await pingMachine(
      { runtime, homeDir: home },
      { machineId: otherScopeId }
    ).catch((error: unknown) => error);

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('execProbe');
  });

  it('rejects the short id of another fleet scope without probing it', async () => {
    const otherScopeId = 'aaaabbbbccccddddeeeeffff00001111';
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      ...runtimeMachine(otherScopeId, 'running'),
      labels: fakeFleetLabels('another-scope'),
    });

    const failure = await pingMachine(
      { runtime, homeDir: home },
      { machineId: 'aaaabbbbcccc' }
    ).catch((error: unknown) => error);

    expect((failure as { cause: string }).cause).toBe('unknown-machine');
    expect(runtime.events).not.toContain('execProbe');
  });

  it('fails with machine-stopped without attempting an exec', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed(runtimeMachine('a', 'exited'));
    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('machine-stopped');
    expect(runtime.events).not.toContain('execProbe');
  });

  it('fails with rejected-handshake when the credential differs', async () => {
    await prepareCredentialPath('cred-a', home);
    await writePreparedCredential('cred-a', home);
    await updateFleetState((state) => {
      state.machines['a'] = {
        id: 'a',
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential: 'different', version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });
    runtime.seed(runtimeMachine('a', 'running'));

    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('rejected-handshake');
  });

  it('reads the credential of an orphan from its mount source', async () => {
    const credential = 'orphan-credential-value';
    const hostPath = credentialPath('orphan', home);
    await prepareCredentialPath('orphan', home);
    await writeFile(hostPath, credential);
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential, version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });
    runtime.seed(runtimeMachine('orphan-1', 'running', hostPath));

    const view = await pingMachine({ runtime, homeDir: home }, { machineId: 'orphan-1' });
    expect(view.version).toBe('1.0.0');
  });

  it('fails with rejected-handshake when no credential exists', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed(runtimeMachine('a', 'running'));
    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('rejected-handshake');
  });

  it('reports a probe error as rejected-handshake', async () => {
    await prepareCredentialPath('cred-a', home);
    await writePreparedCredential('cred-a', home);
    await updateFleetState((state) => {
      state.machines['a'] = {
        id: 'a',
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);
    const runtime = new FakeContainerRuntime({
      probe: () => ({ stdout: '{"v":1,"error":"credential-unreadable"}\n', stderr: '' }),
    });
    runtime.seed(runtimeMachine('a', 'running'));

    const failure = await pingMachine({ runtime, homeDir: home }, { machineId: 'a' }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('rejected-handshake');
    expect((failure as Error).message).toContain('credential-unreadable');
  });
});
