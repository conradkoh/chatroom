import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ContainerIdentity } from './credential-file.js';
import type { ContainerBackend } from './registration.js';
import { startContainerDaemon } from './start-container-daemon.js';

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
