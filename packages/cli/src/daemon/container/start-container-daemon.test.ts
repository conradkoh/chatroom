import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContainerIdentity } from './credential-file.js';
import type { ContainerBackend } from './registration.js';
import { startContainerDaemon } from './start-container-daemon.js';
import { CONTAINER_ENV } from '../ephemeral/paths.js';

const IDENTITY: ContainerIdentity = {
  credential: 'crm_test-token',
  machineId: 'machine-0001',
  image: 'chatroom-ephemeral:1.0.0',
  createdAt: 1_765_350_000_000,
  convexUrl: 'http://host.docker.internal:3210',
};

function failingBackend(error: unknown): ContainerBackend {
  const fail = async (): Promise<never> => {
    throw error;
  };
  return {
    register: fail,
    markOnline: fail,
    markOffline: fail,
    refreshCapabilities: fail,
    heartbeat: fail,
  };
}

function convexCode(code: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code, message: code });
}

describe('startContainerDaemon', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sets exit code 1 when the credential is revoked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exitCodes: number[] = [];

    await startContainerDaemon({
      identity: IDENTITY,
      backend: failingBackend(convexCode('NOT_AUTHENTICATED')),
      stopSignal: new Promise(() => undefined),
      applyGitHubToken: () => undefined,
      setExitCode: (code) => exitCodes.push(code),
    });

    expect(exitCodes).toEqual([1]);
  });

  it('sets exit code 0 when the machine is being deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exitCodes: number[] = [];

    await startContainerDaemon({
      identity: IDENTITY,
      backend: failingBackend(convexCode('MACHINE_DELETION_IN_PROGRESS')),
      stopSignal: new Promise(() => undefined),
      applyGitHubToken: () => undefined,
      setExitCode: (code) => exitCodes.push(code),
    });

    expect(exitCodes).toEqual([0]);
  });
});

describe('startContainerDaemon identity read', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'container-daemon-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    delete process.env[CONTAINER_ENV.credentialFile];
    delete process.env[CONTAINER_ENV.convexUrl];
    delete process.env[CONTAINER_ENV.githubTokenFile];
    delete process.env['GH_TOKEN'];
    delete process.env['GITHUB_TOKEN'];
    await rm(home, { recursive: true, force: true });
  });

  /** A backend that signals a stop once the machine is online. */
  function stopOnOnline(): {
    backend: ContainerBackend;
    stopSignal: Promise<void>;
    registered: string[];
  } {
    let stop!: () => void;
    const stopSignal = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const registered: string[] = [];
    const backend: ContainerBackend = {
      register: async (input) => {
        registered.push(input.machineId);
      },
      markOnline: async () => {
        stop();
      },
      markOffline: async () => undefined,
      refreshCapabilities: async () => undefined,
      heartbeat: async () => undefined,
    };
    return { backend, stopSignal, registered };
  }

  it('retries an empty credential file until the mount settles', async () => {
    const credentialFile = join(home, 'auth-token');
    await writeFile(credentialFile, '');
    process.env[CONTAINER_ENV.credentialFile] = credentialFile;
    process.env[CONTAINER_ENV.convexUrl] = 'http://host.docker.internal:3210';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { backend, stopSignal, registered } = stopOnOnline();
    setTimeout(() => {
      void writeFile(credentialFile, 'crm_test-token');
    }, 50);
    await startContainerDaemon({ backend, stopSignal, applyGitHubToken: () => undefined });

    expect(registered).toEqual([hostname()]);
  });

  it('retries an empty token mount and exposes the token to child processes', async () => {
    const credentialFile = join(home, 'auth-token');
    const tokenFile = join(home, 'github-token');
    await writeFile(credentialFile, 'crm_test-token');
    await writeFile(tokenFile, '');
    process.env[CONTAINER_ENV.credentialFile] = credentialFile;
    process.env[CONTAINER_ENV.convexUrl] = 'http://host.docker.internal:3210';
    process.env[CONTAINER_ENV.githubTokenFile] = tokenFile;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { backend, stopSignal } = stopOnOnline();
    setTimeout(() => {
      void writeFile(tokenFile, 'ghp_settled-token\n');
    }, 50);
    await startContainerDaemon({ backend, stopSignal });

    expect(process.env['GH_TOKEN']).toBe('ghp_settled-token');
    expect(process.env['GITHUB_TOKEN']).toBe('ghp_settled-token');
  });
});
