import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { MachineCredentialClient } from '../auth/machine-credential-client.js';
import type { CreateDeps } from '../deps.js';
import { authCredentialPath, credentialPath, credentialsDir, statePath } from '../paths.js';
import { createMachine } from './create-machine.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const BACKEND = 'http://127.0.0.1:3210';
const GITHUB_TOKEN = 'ghp_test-token';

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
  session: 'active' | 'revoked' | 'unknown' = 'active';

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

  async validateHostSession(): Promise<'active' | 'revoked' | 'unknown'> {
    return this.session;
  }
}

function deps(runtime: FakeContainerRuntime, overrides: Partial<CreateDeps> = {}): CreateDeps {
  return {
    runtime,
    homeDir: '',
    convexUrl: BACKEND,
    credentialClient: new FakeCredentialClient(),
    registrationProbe: { isConnected: async () => true, machineExists: async () => true },
    githubTokenReader: async () => ({ token: GITHUB_TOKEN }),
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

  it('fails with image-pull-failed when the image is absent and the pull fails', async () => {
    const runtime = new FakeContainerRuntime({
      imageAvailable: false,
      pullError: new Error('offline'),
    });
    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );
    expect(failure.cause).toBe('image-pull-failed');
    expect(failure.hints.join(' ')).toContain('ephemeral:image');
    expect(runtime.events).toEqual(['pull']);
  });

  it('pulls the image when it is absent and then creates the machine', async () => {
    const runtime = new FakeContainerRuntime({ imageAvailable: false });

    const view = await createMachine(deps(runtime, { homeDir: home }), {
      image: IMAGE,
      type: 'docker',
    });

    expect(runtime.pulled).toEqual([IMAGE]);
    expect(runtime.events[0]).toBe('pull');
    expect(runtime.events).toContain('create');
    expect(view.state).toBe('running');
  });

  it('fails with image-missing when the image is still absent after the pull', async () => {
    const runtime = new FakeContainerRuntime({ imageAvailable: false, pullStoresImage: false });
    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );
    expect(failure.cause).toBe('image-missing');
    expect(failure.hints.join(' ')).toContain('ephemeral:image');
    expect(runtime.events).toEqual(['pull']);
  });

  it('keeps the cause that the runtime adapter reports for a failed pull', async () => {
    const runtime = new FakeContainerRuntime({
      imageAvailable: false,
      pullError: new FleetCauseError('docker-socket-denied', 'The Docker socket is not permitted.'),
    });
    const failure = await captureFailure(
      createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' })
    );
    expect(failure.cause).toBe('docker-socket-denied');
  });

  it('does not pull when the image is local', async () => {
    const runtime = new FakeContainerRuntime();

    await createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' });

    expect(runtime.pulled).toEqual([]);
    expect(runtime.events).not.toContain('pull');
  });

  it('fails on an invalid backend URL before it reads the token or writes any file', async () => {
    const runtime = new FakeContainerRuntime();
    let tokenReads = 0;
    const failure = await captureFailure(
      createMachine(
        deps(runtime, {
          homeDir: home,
          convexUrl: 'not a url',
          githubTokenReader: async () => {
            tokenReads += 1;
            return { token: GITHUB_TOKEN };
          },
        }),
        {
          image: IMAGE,
          type: 'docker',
        }
      )
    );

    expect(failure.cause).toBe('backend-unavailable');
    expect(runtime.events).toEqual([]);
    expect(tokenReads).toBe(0);
    expect(await readdir(credentialsDir(home, BACKEND)).catch(() => [])).toEqual([]);
  });

  it('copies a source directory, mounts it read-write and reports the copy before the image', async () => {
    const source = join(home, 'parent');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const target = join(home, 'workspace');
    const milestones: string[] = [];
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: target },
        ephemeralChatroomId: 'chatroom-1',
        gitAvailable: false,
        onProgress: (milestone) => {
          milestones.push(milestone);
        },
      }
    );

    expect(await readFile(join(target, 'app.ts'), 'utf8')).toBe('export const value = 1;\n');
    expect(runtime.createInputs[0]?.workspace).toEqual({
      hostPath: target,
      target: '/workspace',
    });
    expect(milestones.indexOf('workspace-copied')).toBeGreaterThanOrEqual(0);
    expect(milestones.indexOf('workspace-copied')).toBeLessThan(milestones.indexOf('image-ready'));
    const state = await readFleetState(home, BACKEND);
    expect(state.state.machines[view.runtimeId]?.ephemeralChatroomId).toBe('chatroom-1');
  });

  it('fails with workspace-missing before any container exists', async () => {
    const runtime = new FakeContainerRuntime();
    const failure = await captureFailure(
      createMachine(
        deps(runtime, { homeDir: home }),
        { image: IMAGE, type: 'docker' },
        {
          fromDir: { sourceDir: join(home, 'missing'), targetDir: join(home, 'workspace') },
          gitAvailable: false,
        }
      )
    );
    expect(failure.cause).toBe('workspace-missing');
    expect(runtime.events).toEqual([]);
  });

  it('creates every credential path before create and writes them before start', async () => {
    const atCreate = {
      probeRegular: false,
      probeValue: 'not-read',
      authRegular: false,
      githubRegular: false,
      githubValue: 'not-read',
    };
    const atStart = {
      probeValue: '',
      authValue: '',
      githubValue: '',
      env: {} as Record<string, string>,
    };
    const runtime = new FakeContainerRuntime({
      beforeCreate: async (input) => {
        const probe = await stat(input.credential.hostPath);
        const auth = await stat(input.authCredential.hostPath);
        atCreate.probeRegular = probe.isFile();
        atCreate.probeValue = (await readFile(input.credential.hostPath, 'utf8')).trim();
        atCreate.authRegular = auth.isFile();
        const githubPath = input.githubToken?.hostPath ?? '';
        const github = await stat(githubPath);
        atCreate.githubRegular = github.isFile();
        atCreate.githubValue = (await readFile(githubPath, 'utf8')).trim();
        atStart.env = input.env;
      },
      beforeStart: async (machine) => {
        const probe = machine.credentialHostPath ?? '';
        const auth = machine.authCredentialHostPath ?? '';
        atStart.probeValue = (await readFile(probe, 'utf8')).trim();
        atStart.authValue = (await readFile(auth, 'utf8')).trim();
        atStart.githubValue = (await readFile(machine.githubTokenHostPath ?? '', 'utf8')).trim();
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
    // so every path must exist at create time.
    expect(atCreate.probeRegular).toBe(true);
    expect(atCreate.probeValue).toBe('');
    expect(atCreate.authRegular).toBe(true);
    expect(atCreate.githubRegular).toBe(true);
    expect(atCreate.githubValue).toBe('');
    // The probe value, the minted machine credential and the host GitHub token
    // are written before start.
    expect(atStart.probeValue.length).toBeGreaterThan(0);
    expect(atStart.authValue).toBe('crm_proof-token');
    expect(atStart.githubValue).toBe(GITHUB_TOKEN);

    const input = runtime.createInputs[0];
    expect(input?.credential.target).toBe('/run/chatroom/fleet/credential');
    expect(input?.authCredential.target).toBe('/run/chatroom/fleet/auth-token');
    expect(input?.githubToken?.target).toBe('/run/chatroom/fleet/github-token');
    expect(input?.env).toEqual({
      CHATROOM_CONVEX_URL: 'http://host.docker.internal:3210',
      CHATROOM_MACHINE_IMAGE: IMAGE,
      CHATROOM_MACHINE_CREATED_AT: expect.any(String),
      CHATROOM_MACHINE_CREDENTIAL_FILE: '/run/chatroom/fleet/auth-token',
      CHATROOM_GITHUB_TOKEN_FILE: '/run/chatroom/fleet/github-token',
    });

    const probePath = input?.credential.hostPath ?? '';
    const authPath = input?.authCredential.hostPath ?? '';
    const githubPath = input?.githubToken?.hostPath ?? '';
    expect(probePath).toContain(join('.chatroom', 'fleets'));
    expect(probePath).toContain(join('credentials'));
    expect((await stat(probePath)).mode & 0o777).toBe(0o600);
    expect((await stat(authPath)).mode & 0o777).toBe(0o600);
    expect((await stat(githubPath)).mode & 0o777).toBe(0o600);

    const { state } = await readFleetState(home, BACKEND);
    expect(state.machines[view.runtimeId]?.recordedState).toBe('running');
    expect(state.machines[view.runtimeId]?.image).toBe(IMAGE);
    expect(state.machines[view.runtimeId]?.authCredentialId).toBeTruthy();
    expect(state.machines[view.runtimeId]?.githubTokenId).toBeTruthy();
  });

  it('never puts a credential in the container environment or argv', async () => {
    const runtime = new FakeContainerRuntime();
    await createMachine(deps(runtime, { homeDir: home }), { image: IMAGE, type: 'docker' });

    const input = runtime.createInputs[0];
    expect(input).toBeDefined();
    const created = JSON.stringify(input);
    expect(created).not.toContain('crm_proof-token');
    expect(created).not.toContain(GITHUB_TOKEN);
    expect(Object.keys(input?.env ?? {})).not.toContain('CHATROOM_MACHINE_CREDENTIAL');
    expect(Object.values(input?.env ?? {})).not.toContain('crm_proof-token');
    expect(Object.values(input?.env ?? {})).not.toContain(GITHUB_TOKEN);
  });

  it('creates a machine without a GitHub mount when no token is available and warns once', async () => {
    const runtime = new FakeContainerRuntime();
    const warnings: string[] = [];

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        githubTokenReader: async () => ({
          token: null,
          reason: 'gh is not authenticated',
          code: 'gh-unauthenticated',
        }),
        warn: (message) => warnings.push(message),
      }),
      { image: IMAGE, type: 'docker' }
    );

    expect(view.state).toBe('running');
    expect(runtime.machines.size).toBe(1);
    expect(warnings).toEqual([
      'No GitHub token was passed to the ephemeral machine: gh is not authenticated.',
    ]);

    const input = runtime.createInputs[0];
    expect(input?.githubToken).toBeUndefined();
    expect(input?.env).not.toHaveProperty('CHATROOM_GITHUB_TOKEN_FILE');
    expect(
      (await readFleetState(home, BACKEND)).state.machines[view.runtimeId]?.githubTokenId
    ).toBeUndefined();
    const files = await readdir(credentialsDir(home, BACKEND));
    expect(files.some((name) => name.endsWith('.github-token'))).toBe(false);
  });

  it('treats a thrown token read as a missing token and still creates the machine', async () => {
    const runtime = new FakeContainerRuntime();
    const warnings: string[] = [];

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        githubTokenReader: async () => {
          throw new Error('gh exploded');
        },
        warn: (message) => warnings.push(message),
      }),
      { image: IMAGE, type: 'docker' }
    );

    expect(view.state).toBe('running');
    expect(warnings).toEqual([
      'No GitHub token was passed to the ephemeral machine: the GitHub token read failed.',
    ]);
    expect(runtime.createInputs[0]?.githubToken).toBeUndefined();
  });

  it('removes the host GitHub token file when create rolls back', async () => {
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
    const githubPath = runtime.createInputs[0]?.githubToken?.hostPath ?? '';
    expect(githubPath).toContain('.github-token');
    await expect(stat(githubPath)).rejects.toThrow();
    const files = (await readdir(credentialsDir(home, BACKEND))).filter((name) =>
      name.endsWith('.github-token')
    );
    expect(files).toEqual([]);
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
    expect((await readFleetState(home, BACKEND)).state.machines).toEqual({});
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
          registrationProbe: { isConnected: async () => false, machineExists: async () => true },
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
    expect((await readFleetState(home, BACKEND)).state.machines).toEqual({});

    const input = runtime.createInputs[0];
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
  });

  it('emits every milestone in the documented order', async () => {
    const runtime = new FakeContainerRuntime();
    const milestones: string[] = [];

    await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      {
        onProgress: (milestone) => {
          milestones.push(milestone);
        },
      }
    );

    expect(milestones).toEqual([
      'credentials-preparing',
      'image-ready',
      'container-created',
      'credentials-delivered',
      'container-started',
      'channel-open',
      'registered',
    ]);
  });

  it('never fails a create when the progress callback throws', async () => {
    const runtime = new FakeContainerRuntime();
    const warnings: string[] = [];

    const view = await createMachine(
      deps(runtime, { homeDir: home, warn: (message) => warnings.push(message) }),
      { image: IMAGE, type: 'docker' },
      {
        onProgress: () => {
          throw new Error('progress sink is down');
        },
      }
    );

    expect(view.state).toBe('running');
    expect(runtime.events).toContain('start');
    expect(warnings[0]).toContain('Progress report failed at credentials-preparing');
  });

  it('reports credential-revoked when the session is revoked on registration timeout', async () => {
    const credentialClient = new FakeCredentialClient();
    credentialClient.session = 'revoked';
    const runtime = new FakeContainerRuntime();

    const failure = await captureFailure(
      createMachine(
        deps(runtime, {
          homeDir: home,
          credentialClient,
          registrationProbe: {
            isConnected: async () => false,
            machineExists: async () => true,
          },
        }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, registrationTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('credential-revoked');
    expect(runtime.machines.size).toBe(0);
    expect(credentialClient.revoked).toEqual(['machine-0000']);
  });

  it('reports credential-revoked when the machine row is missing on registration timeout', async () => {
    const runtime = new FakeContainerRuntime();

    const failure = await captureFailure(
      createMachine(
        deps(runtime, {
          homeDir: home,
          registrationProbe: {
            isConnected: async () => false,
            machineExists: async () => false,
          },
        }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, registrationTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('credential-revoked');
    expect(runtime.machines.size).toBe(0);
  });

  it('warns once about a missing GitHub token when registration times out', async () => {
    const warnings: string[] = [];
    const runtime = new FakeContainerRuntime();

    const failure = await captureFailure(
      createMachine(
        deps(runtime, {
          homeDir: home,
          registrationProbe: { isConnected: async () => false, machineExists: async () => true },
          githubTokenReader: async () => ({
            token: null,
            reason: 'gh is not authenticated',
            code: 'gh-unauthenticated',
          }),
          warn: (message) => warnings.push(message),
        }),
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, registrationTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('registration-timeout');
    expect(warnings).toEqual([
      'No GitHub token was passed to the ephemeral machine: gh is not authenticated.',
    ]);
  });

  it('removes the machine and every credential when the handshake times out', async () => {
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
    expect((await readFleetState(home, BACKEND)).state.machines).toEqual({});

    const input = runtime.createInputs[0];
    await expect(stat(input?.credential.hostPath ?? '')).rejects.toThrow();
    await expect(stat(input?.authCredential.hostPath ?? '')).rejects.toThrow();
    await expect(stat(input?.githubToken?.hostPath ?? '')).rejects.toThrow();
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
        await rm(statePath(home, BACKEND), { force: true });
        await mkdir(statePath(home, BACKEND), { recursive: true });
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
    expect(credentialPath('unused', home, BACKEND)).toContain('.token');
    expect(authCredentialPath('unused', home, BACKEND)).toContain('.auth-token');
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
    expect(
      (await readFleetState(home, BACKEND)).state.machines[view.runtimeId]?.recordedState
    ).toBe('running');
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
    expect((await readFleetState(home, BACKEND)).state.machines).toEqual({});
  });

  it('writes the host gh credential helper into a copied repository', async () => {
    const source = join(home, 'parent-repo');
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const target = join(home, 'workspace');
    const calls: string[][] = [];
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: target },
        gitAvailable: true,
        workspaceRun: async (_command, args) => {
          calls.push([...args]);
          return { code: 0, stdout: '', stderr: '' };
        },
      }
    );

    expect(calls.some((args) => args.includes('credential.helper'))).toBe(true);
    expect(calls.at(-1)).toContain('!gh auth git-credential');
    expect(view.credentialWarning).toBeUndefined();
  });

  it('returns the token warning code when the host read fails', async () => {
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        githubTokenReader: async () => ({
          token: null,
          reason: 'gh is not authenticated',
          code: 'gh-unauthenticated',
        }),
      }),
      { image: IMAGE, type: 'docker' }
    );

    expect(view.state).toBe('running');
    expect(view.credentialWarning).toBe('gh-unauthenticated');
  });

  it('reports git-missing when the copy has a repository and the host has no git', async () => {
    const source = join(home, 'parent-no-git');
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const runtime = new FakeContainerRuntime();
    let helperWrites = 0;

    const view = await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'workspace-no-git') },
        gitAvailable: false,
        workspaceRun: async () => {
          helperWrites += 1;
          return { code: 0, stdout: '', stderr: '' };
        },
      }
    );

    expect(view.credentialWarning).toBe('git-missing');
    // The copy has no repository, so no credential helper applies.
    expect(helperWrites).toBe(0);
  });

  it('reports git-missing ahead of a failed token read and writes no helper', async () => {
    const source = join(home, 'parent-both-missing');
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const runtime = new FakeContainerRuntime();
    const warnings: string[] = [];
    let helperWrites = 0;

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        githubTokenReader: async () => ({
          token: null,
          reason: 'gh is not authenticated',
          code: 'gh-unauthenticated',
        }),
        warn: (message) => warnings.push(message),
      }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'workspace-both-missing') },
        gitAvailable: false,
        workspaceRun: async () => {
          helperWrites += 1;
          return { code: 0, stdout: '', stderr: '' };
        },
      }
    );

    // One field holds one code, so the skipped repository wins.
    expect(view.credentialWarning).toBe('git-missing');
    expect(helperWrites).toBe(0);
    // The token fact still reaches the host log.
    expect(warnings).toEqual([
      'No GitHub token was passed to the ephemeral machine: gh is not authenticated.',
    ]);
  });

  it('writes one diagnostic when the parent repository cannot travel', async () => {
    const source = join(home, 'parent-pointer');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, '.git'), 'gitdir: /elsewhere/repo/.git\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const runtime = new FakeContainerRuntime();
    const warnings: string[] = [];

    const view = await createMachine(
      deps(runtime, { homeDir: home, warn: (message) => warnings.push(message) }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'workspace-pointer') },
        gitAvailable: true,
      }
    );

    expect(view.state).toBe('running');
    // No setup code exists for this case, so only the host log names it.
    expect(view.credentialWarning).toBeUndefined();
    expect(warnings).toEqual([
      'The copied workspace has no repository: the parent uses a .git file or an external work tree.',
    ]);
  });

  it('reports no warning for a plain copy with a host token', async () => {
    const source = join(home, 'plain-parent');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, { homeDir: home }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'plain-workspace') },
        gitAvailable: false,
      }
    );

    expect(view.credentialWarning).toBeUndefined();
  });

  it('warns once and keeps the create when the helper write fails', async () => {
    const source = join(home, 'parent-helper-fails');
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const warnings: string[] = [];
    const runtime = new FakeContainerRuntime();

    const view = await createMachine(
      deps(runtime, { homeDir: home, warn: (message) => warnings.push(message) }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'workspace-helper-fails') },
        gitAvailable: true,
        workspaceRun: async () => ({ code: 1, stdout: '', stderr: 'config failed' }),
      }
    );

    expect(view.state).toBe('running');
    expect(view.credentialWarning).toBe('gh-check-failed');
    expect(warnings).toEqual(['The copied workspace has no GitHub credential helper.']);
  });

  it('writes no helper when the copy has a repository and the host read fails', async () => {
    const source = join(home, 'parent-copied-no-token');
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(source, 'app.ts'), 'export const value = 1;\n');
    const runtime = new FakeContainerRuntime();
    const calls: string[][] = [];

    const view = await createMachine(
      deps(runtime, {
        homeDir: home,
        githubTokenReader: async () => ({
          token: null,
          reason: 'gh is not authenticated',
          code: 'gh-unauthenticated',
        }),
      }),
      { image: IMAGE, type: 'docker' },
      {
        fromDir: { sourceDir: source, targetDir: join(home, 'workspace-copied-no-token') },
        gitAvailable: true,
        workspaceRun: async (_command, args) => {
          calls.push([...args]);
          return { code: 0, stdout: '', stderr: '' };
        },
      }
    );

    expect(view.state).toBe('running');
    expect(view.credentialWarning).toBe('gh-unauthenticated');
    // Without a token there is nothing for the helper to ask, so no write runs.
    expect(calls).toEqual([]);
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
