import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fleetDaemonRun } from './daemon-run.js';

const {
  getConvexUrl,
  acquireFleetSingleton,
  cleanupFleetFiles,
  cleanupLegacyCredentials,
  ensureHostId,
  order,
} = vi.hoisted(() => {
  const order: string[] = [];
  return {
    getConvexUrl: vi.fn(),
    acquireFleetSingleton: vi.fn(),
    cleanupFleetFiles: vi.fn(),
    cleanupLegacyCredentials: vi.fn(),
    ensureHostId: vi.fn(),
    order,
  };
});

vi.mock('../../daemon/ephemeral/application/daemon-lifecycle.js', () => ({
  acquireFleetSingleton,
  cleanupFleetFiles,
}));

vi.mock('../../daemon/ephemeral/application/legacy-credentials-cleanup.js', () => ({
  cleanupLegacyEphemeralCredentials: cleanupLegacyCredentials,
}));

vi.mock('../../daemon/ephemeral/state/state-store.js', () => ({
  ensureHostId,
}));

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl,
  getConvexClient: vi.fn(),
}));

describe('fleetDaemonRun', () => {
  const stopAfterHostId = new Error('stop after host id');
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    getConvexUrl.mockReturnValue('https://chatroom-cloud.duskfare.com');
    acquireFleetSingleton.mockImplementation(async () => {
      order.push('acquire');
      return { acquired: true, pid: process.pid };
    });
    cleanupLegacyCredentials.mockImplementation(async () => {
      order.push('cleanup');
      return { removedFiles: [], removedDirectories: [], warnings: [] };
    });
    ensureHostId.mockImplementation(async () => {
      order.push('ensure-host-id');
      throw stopAfterHostId;
    });
    cleanupFleetFiles.mockResolvedValue(undefined);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('cleans legacy ephemeral credentials before initializing the host id', async () => {
    await expect(fleetDaemonRun()).rejects.toThrow('stop after host id');

    expect(cleanupLegacyCredentials).toHaveBeenCalledWith({ warn: expect.any(Function) });
    expect(order).toEqual(['acquire', 'cleanup', 'ensure-host-id']);
    expect(cleanupLegacyCredentials.mock.invocationCallOrder[0]).toBeLessThan(
      ensureHostId.mock.invocationCallOrder[0] as number
    );
  });

  it('warns and continues to host initialization when legacy cleanup rejects', async () => {
    cleanupLegacyCredentials.mockImplementationOnce(async () => {
      order.push('cleanup');
      throw new Error('disk error');
    });

    await expect(fleetDaemonRun()).rejects.toThrow('stop after host id');

    expect(consoleError).toHaveBeenCalledWith('⚠️  Legacy credential cleanup failed: disk error');
    expect(order).toEqual(['acquire', 'cleanup', 'ensure-host-id']);
  });
});
