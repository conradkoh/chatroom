import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { MachineCredentialClient } from '../auth/machine-credential-client.js';
import type { CreateDeps } from '../deps.js';
import { authCredentialPath, credentialPath, statePath } from '../paths.js';
import { createMachine } from './create-machine.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const BACKEND = 'http://127.0.0.1:3210';

async function captureFailure(promise: Promise<unknown>): Promise<FleetCauseError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FleetCauseError);
    return error as FleetCauseError;
  }
  throw new Error('Expected the operation to fail');
}

class FakeCredentialClient implements MachineCredentialClient {
  readonly minted: string[] = [];
  readonly revoked: string[] = [];
  mintFailure: unknown = null;
  revokeFailure: unknown = null;
  onMint: (() => void) | null = null;

  async mint(input: { machineId: string }): Promise<{ credential: string }> {
    this.minted.push(input.machineId);
    this.onMint?.();
    if (this.mintFailure !== null) throw this.mintFailure;
    return { credential: 'crm_proof-token' };
  }

  async revoke(machineId: string): Promise<void> {
    this.revoked.push(machineId);
    if (this.revokeFailure !== null) throw this.revokeFailure;
  }
}

function deps(runtime: FakeContainerRuntime, overrides: Partial<CreateDeps> = {}): CreateDeps {
  return {
    runtime,
    homeDir: '',
    convexUrl: BACKEND,
    credentialClient: new FakeCredentialClient(),
    registrationProbe: { isConnected: async () => true },
    ...overrides,
  } as CreateDeps;
}

describe('createMachine', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-create-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('fails before create when the image is missing', async () => {
    const runtime = new FakeContainerRuntime({ imageAvailable: false });
    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );
    expect(failure.cause).toBe('image-missing');
    expect(failure.hints[0]).toContain('ephemeral:image');
    expect(runtime.events).toEqual([]);
  });

  it('creates both credential paths before create and writes them before start', async () => {
    const atCreate = { probeRegular: false, probeValue: 'not-read', authRegular: false };
    const atStart = { probeValue: '', authValue: '', env: {} as Record<string, string> };
    const runtime = new FakeContainerRuntime({
      beforeCreate: async (input) => {
        const probe = await stat(input.credential.hostPath);
        const auth = await stat(input.authCredential.hostPath);
        atCreate.probeRegular = probe.isFile();
        atCreate.probeValue = (await readFile(input.credential.hostPath, 'utf8')).trim();
        atCreate.authRegular = auth.isFile();
        atStart.env = input.env;
      },
      beforeStart: async (machine) => {
        const probe = machine.credentialHostPath ?? '';
        const auth = machine.authCredentialHostPath ?? '';
        atStart.probeValue = (await readFile(probe, 'utf8')).trim();
        atStart.authValue = (await readFile(auth, 'utf8')).trim();
      },
    });

    const view = await createMachine(deps(runtime, { homeDir: home }), {
      image: IMAGE,
      type: 'docker',
    });

    expect(view.state).toBe('running');
    expect(view.image).toBe(IMAGE);
    expect(view.runtimeId).toBe('machine-0000');
    expect(view.machineId).toBe('machine-0000');
    expect(runtime.events.slice(0, 3)).toEqual(['create', 'start', 'execProbe']);
    // Docker accepts a missing source at create and makes a directory at start,
    // so both paths must exist at create time.
    expect(atCreate.probeRegular).toBe(true);
    expect(atCreate.probeValue).toBe('');
    expect(atCreate.authRegular).toBe(true);
    // The probe value and the minted machine credential are written before start.
    expect(atStart.probeValue.length).toBeGreaterThan(0);
    expect(atStart.authValue).toBe('crm_proof-token');

    const input = runtime.createInputs[0];
    expect(input?.credential.target).toBe('/run/chatroom/fleet/credential');
    expect(input?.authCredential.target).toBe('/run/chatroom/fleet/auth-token');
    expect(input?.env).toEqual({
      CHATROOM_CONVEX_URL: 'http://host.docker.internal:3210',
      CHATROOM_MACHINE_IMAGE: IMAGE,
      CHATROOM_MACHINE_CREATED_AT: expect.any(String),
      CHATROOM_MACHINE_CREDENTIAL_FILE: '/run/chatroom/fleet/auth-token',
    });

    const probePath = input?.credential.hostPath ?? '';
    const authPath = input?.authCredential.hostPath ?? '';
    expect(probePath).toContain(join('.chatroom', 'fleet', 'credentials'));
    expect((await stat(probePath)).mode & 0o777).toBe(0o600);
    expect((await stat(authPath)).mode & 0o777).toBe(0o600);

    const { state } = await readFleetState(home);
    expect(state.machines[view.runtimeId]?.recordedState).toBe('running');
    expect(state.machines[view.runtimeId]?.image).toBe(IMAGE);
    expect(state.machines[view.runtimeId]?.authCredentialId).toBeTruthy();
  });

  it('never puts the machine credential in the container environment or argv', async () => {
    const runtime = new FakeContainerRuntime();
    await createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' });

    const input = runtime.createInputs[0];
    expect(input).toBeDefined();
    const created = JSON.stringify(input);
    expect(created).not.toContain('crm_proof-token');
    expect(Object.keys(input?.env ?? {})).not.toContain('CHATROOM_MACHINE_CREDENTIAL');
    expect(Object.values(input?.env ?? {})).not.toContain('crm_proof-token');
  });

  it('mints exactly one credential after create and before start', async () => {
    const credentialClient = new FakeCredentialClient();
    const order: string[] = [];
    credentialClient.onMint = () => order.push('mint');
    const runtime = new FakeContainerRuntime();
    const create = runtime.create.bind(runtime);
    const start = runtime.start.bind(runtime);
    runtime.create = async (input) => {
      order.push('create');
      return await create(input);
    };
    runtime.start = async (id) => {
      order.push('start');
      await start(id);
    };

    await createMachine(deps(runtime, { homeDir: home, credentialClient }), {
      image: IMAGE,
      type: 'docker',
    });

    expect(credentialClient.minted).toEqual(['machine-0000']);
    expect(order).toEqual(['create', 'mint', 'start']);
  });

  it('exits with backend-unavailable and leaves no container when the backend is down', async () => {
    const credentialClient = new FakeCredentialClient();
    credentialClient.mintFailure = new FleetCauseError(
      'backend-unavailable',
      'Cannot reach the backend at http://127.0.0.1:3210.'
    );
    const runtime = new FakeContainerRuntime();

    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home, credentialClient }), {
        image: IMAGE,
        type: 'docker',
      })
    );

    expect(failure.cause).toBe('backend-unavailable');
    expect(runtime.events).not.toContain('start');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});
  });

  it('removes the container and never starts it when the mint fails', async () => {
    const credentialClient = new FakeCredentialClient();
    credentialClient.mintFailure = new Error('backend refused the mint');
    const runtime = new FakeContainerRuntime();

    await expect(
      createMachine(deps(runtime, { homeDir: home, credentialClient }), {
        image: IMAGE,
        type: 'docker',
      })
    ).rejects.toThrow('backend refused the mint');

    expect(runtime.events).not.toContain('start');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect(credentialClient.revoked).toEqual(['machine-0000']);

    const input = runtime.createInputs[0];
    await expect(stat(input?.credential.hostPath ?? '')).rejects.toThrow();
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
  });

  it('removes the container and revokes the credential when registration times out', async () => {
    const credentialClient = new FakeCredentialClient();
    const runtime = new FakeContainerRuntime();
    const failures: string[] = [];

    const failure = await captureFailure(
      createMachine(
        deps(runtime, {
          homeDir: home,
          credentialClient,
          registrationProbe: { isConnected: async () => false },
          warn: (message) => failures.push(message),
        }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, registrationTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('registration-timeout');
    expect(runtime.machines.size).toBe(0);
    expect(runtime.events).toContain('remove');
    expect(credentialClient.revoked).toEqual(['machine-0000']);
    expect(failures).toEqual([]);
    expect((await readFleetState(home)).state.machines).toEqual({});

    const input = runtime.createInputs[0];
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
  });

  it('removes the machine and both credentials when the handshake times out', async () => {
    const runtime = new FakeContainerRuntime({
      probe: () => {
        throw new Error('probe not ready');
      },
    });

    const failure = await captureFailure(
      createMachine(
        deps(runtime, { homeDir: home }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('handshake-timeout');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});

    const input = runtime.createInputs[0];
    await expect(stat(input?.credential.hostPath ?? '')).rejects.toThrow();
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
  });

  it('rejects a probe that answers with a different credential and cleans up', async () => {
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential: 'someone-else', version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });

    const failure = await captureFailure(
      createMachine(
        deps(runtime, { homeDir: home }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('rejected-handshake');
    expect(runtime.machines.size).toBe(0);
  });

  it('removes the machine and credentials when the record write fails', async () => {
    const runtime = new FakeContainerRuntime({
      beforeStart: async () => {
        // Make the atomic rename fail after the handshake succeeds.
        await rm(statePath(home), { force: true });
        await mkdir(statePath(home), { recursive: true });
      },
    });

    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );

    expect(failure.cause).toBe('state-unreadable');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);

    const input = runtime.createInputs[0];
    await expect(stat(input?.credential.hostPath ?? '')).rejects.toThrow();
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
  });

  it('never starts the machine when a credential path is not a regular file', async () => {
    let started = false;
    const runtime = new FakeContainerRuntime({
      beforeStart: () => {
        started = true;
        return Promise.resolve();
      },
    });

    const originalCreate = runtime.create.bind(runtime);
    runtime.create = async (input) => {
      const result = await originalCreate(input);
      // Replace the prepared auth file with a directory: the path is no longer
      // a regular file, so the machine credential can never be started.
      await rm(input.authCredential.hostPath, { force: true });
      await mkdir(input.authCredential.hostPath, { recursive: true });
      return result;
    };

    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );

    expect(failure.cause).toBe('state-unreadable');
    expect(started).toBe(false);
    expect(runtime.machines.size).toBe(0);
    expect(credentialPath('unused', home)).toContain('.token');
    expect(authCredentialPath('unused', home)).toContain('.auth-token');
  });

  it('retries a probe that reports an unreadable credential until the credential is visible', async () => {
    let probes = 0;
    const runtime = new FakeContainerRuntime({
      probe: async (machine) => {
        probes += 1;
        if (probes === 1) {
          return { stdout: '{"v":1,"error":"credential-unreadable"}\n', stderr: '' };
        }
        const credential = (await readFile(machine.credentialHostPath ?? '', 'utf8')).trim();
        return {
          stdout: `${JSON.stringify({ v: 1, credential, version: '1.0.0', pong: true })}\n`,
          stderr: '',
        };
      },
    });

    const view = await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      { handshakeTimeoutMs: 200, pollIntervalMs: 5 }
    );

    expect(probes).toBe(2);
    expect(view.state).toBe('running');
    expect((await readFleetState(home)).state.machines[view.runtimeId]?.recordedState).toBe(
      'running'
    );
    expect(runtime.machines.size).toBe(1);
  });

  it('times out and cleans up when every probe reports an unreadable credential', async () => {
    const warnings: string[] = [];
    const runtime = new FakeContainerRuntime({
      probe: () => ({ stdout: '{"v":1,"error":"credential-unreadable"}\n', stderr: '' }),
    });

    const failure = await captureFailure(
      createMachine(
        deps(runtime, { homeDir: home, warn: (message) => warnings.push(message) }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 50, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('handshake-timeout');
    expect(warnings).toEqual([
      'The probe in the ephemeral machine reported: credential-unreadable',
    ]);
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});
  });

  it('queues no backend write on a successful create', async () => {
    const queued: string[] = [];
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        sync: {
          enqueueDelete: async (machineId) => {
            queued.push(machineId);
            return { status: 'pending' };
          },
        },
      }),
      { image: IMAGE, type: 'docker' }
    );

    expect(view.state).toBe('running');
    expect(queued).toEqual([]);
  });
});
