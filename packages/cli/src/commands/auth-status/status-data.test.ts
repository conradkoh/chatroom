import { getFunctionName } from 'convex/server';
import { describe, expect, it, vi } from 'vitest';

import type { AuthStatusDeps } from './deps.js';
import { collectAuthStatusData } from './status-data.js';
import { api } from '../../api.js';

const OWNERSHIP_FN = getFunctionName(api.machines.getMachineOwnership as never);

function isOwnershipEndpoint(endpoint: unknown): boolean {
  return getFunctionName(endpoint as never) === OWNERSHIP_FN;
}

const AUTH_DATA = {
  sessionId: 'session-1',
  createdAt: '2024-01-01T00:00:00.000Z',
  deviceName: 'test-device',
};

const MACHINE_CONFIG = {
  machineId: 'machine-1',
  hostname: 'test-host',
  os: 'darwin',
  availableHarnesses: ['opencode-sdk'] as const,
  harnessVersions: {},
  registeredAt: '2024-01-01T00:00:00.000Z',
  lastSyncedAt: '2024-01-01T00:00:00.000Z',
};

function createDeps(overrides: Partial<AuthStatusDeps> = {}): AuthStatusDeps {
  return {
    backend: {
      query: vi.fn().mockImplementation((endpoint: unknown) => {
        if (isOwnershipEndpoint(endpoint)) return Promise.resolve({ state: 'owned' });
        return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
      }),
    },
    session: {
      loadAuthData: vi.fn().mockResolvedValue(AUTH_DATA),
      getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.jsonc'),
      isAuthenticated: vi.fn().mockResolvedValue(true),
    },
    getVersion: vi.fn().mockReturnValue('1.187.1'),
    loadMachineConfig: vi.fn().mockResolvedValue(MACHINE_CONFIG),
    ...overrides,
  };
}

describe('collectAuthStatusData', () => {
  it('reports no credential as not_authenticated', async () => {
    const deps = createDeps({
      session: {
        loadAuthData: vi.fn().mockResolvedValue(null),
        getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.jsonc'),
        isAuthenticated: vi.fn().mockResolvedValue(false),
      },
    });

    const data = await collectAuthStatusData(deps);

    expect(data.authenticated).toBe(false);
    expect(data.session).toBe('not_authenticated');
    expect(data.userId).toBeNull();
    expect(data.machineOwnership).toBeNull();
    expect(deps.backend.query).not.toHaveBeenCalled();
  });

  it('reports a valid session and owned machine', async () => {
    const deps = createDeps();

    const data = await collectAuthStatusData(deps);

    expect(data).toMatchObject({
      authenticated: true,
      session: 'valid',
      userId: 'user-1',
      userName: 'Test User',
      machineId: 'machine-1',
      machineOwnership: 'owned',
      ownershipError: null,
      cliVersion: '1.187.1',
    });
  });

  it('reports an invalid session with its reason and no ownership query', async () => {
    const deps = createDeps({
      backend: {
        query: vi.fn().mockResolvedValue({ valid: false, reason: 'Session expired' }),
      },
    });

    const data = await collectAuthStatusData(deps);

    expect(data).toMatchObject({
      authenticated: true,
      session: 'invalid',
      reason: 'Session expired',
      ownershipError: 'session is not valid',
    });
    expect(
      (deps.backend.query as ReturnType<typeof vi.fn>).mock.calls.filter(([endpoint]) =>
        isOwnershipEndpoint(endpoint)
      )
    ).toHaveLength(0);
  });

  it('reports a backend error as unavailable', async () => {
    const deps = createDeps({
      backend: {
        query: vi.fn().mockRejectedValue(new Error('Network error')),
      },
    });

    const data = await collectAuthStatusData(deps);

    expect(data).toMatchObject({
      authenticated: true,
      session: 'unavailable',
      reason: 'Network error',
      machineId: null,
    });
  });

  it('reports a timeout as unavailable', async () => {
    const deps = createDeps({
      backend: {
        query: vi.fn().mockImplementation(() => new Promise(() => undefined)),
      },
    });

    const data = await collectAuthStatusData(deps, { timeoutMs: 5 });

    expect(data.session).toBe('unavailable');
    expect(data.reason).toContain('Timed out');
  });

  it('records a credential load error without throwing', async () => {
    const deps = createDeps({
      session: {
        loadAuthData: vi.fn().mockRejectedValue(new Error('Storage read failed')),
        getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.jsonc'),
        isAuthenticated: vi.fn().mockResolvedValue(true),
      },
    });

    const data = await collectAuthStatusData(deps);

    expect(data.authenticated).toBe(false);
    expect(data.loadError).toBe('Storage read failed');
  });

  it('reports ownership query failure as unknown ownership with an error', async () => {
    const deps = createDeps({
      backend: {
        query: vi.fn().mockImplementation((endpoint: unknown) => {
          if (isOwnershipEndpoint(endpoint)) {
            return Promise.reject(new Error('ownership backend down'));
          }
          return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
        }),
      },
    });

    const data = await collectAuthStatusData(deps);

    expect(data.machineOwnership).toBe('unknown');
    expect(data.ownershipError).toBe('ownership backend down');
  });
});
