/**
 * auth-status Unit Tests
 *
 * Tests the auth-status command using injected dependencies.
 * Covers: auth (exits/returns when not authenticated), success, validation error,
 * and the four backend ownership states.
 */

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthStatusDeps } from './deps.js';
import { authStatus } from './index.js';
import { api } from '../../api.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const OWNERSHIP_FN = getFunctionName(api.machines.getMachineOwnership as never);

function isOwnershipEndpoint(endpoint: unknown): boolean {
  return getFunctionName(endpoint as never) === OWNERSHIP_FN;
}

const TEST_AUTH_DATA = {
  sessionId: 'test-session-id',
  createdAt: '2024-01-01T00:00:00.000Z',
  deviceName: 'test-device',
};

function createMockDeps(overrides?: Partial<AuthStatusDeps>): AuthStatusDeps {
  return {
    backend: {
      query: vi.fn().mockImplementation((endpoint: unknown) => {
        if (isOwnershipEndpoint(endpoint)) {
          return Promise.resolve({ state: 'owned' });
        }
        return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
      }),
    },
    session: {
      loadAuthData: vi.fn().mockResolvedValue(TEST_AUTH_DATA),
      getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.jsonc'),
      isAuthenticated: vi.fn().mockResolvedValue(true),
    },
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    loadMachineConfig: vi.fn().mockResolvedValue({
      machineId: 'machine-123',
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'] as const,
      harnessVersions: {},
      registeredAt: '2024-01-01T00:00:00.000Z',
      lastSyncedAt: '2024-01-01T00:00:00.000Z',
    }),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

let logSpy: any;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function getAllLogOutput(): string {
  return logSpy.mock.calls.map((c: unknown[]) => (c as string[]).join(' ')).join('\n');
}

function ownershipCallCount(deps: AuthStatusDeps): number {
  return (deps.backend.query as ReturnType<typeof vi.fn>).mock.calls.filter(([endpoint]) =>
    isOwnershipEndpoint(endpoint)
  ).length;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('authStatus', () => {
  describe('authentication', () => {
    it('shows not authenticated when not logged in', async () => {
      const deps = createMockDeps({
        session: {
          loadAuthData: vi.fn().mockResolvedValue(null),
          getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.jsonc'),
          isAuthenticated: vi.fn().mockResolvedValue(false),
        },
      });

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Not authenticated');
      expect(getAllLogOutput()).toContain('chatroom auth login');
      expect(deps.backend.query).not.toHaveBeenCalled();
    });
  });

  describe('success', () => {
    it('shows auth status and validates session when authenticated', async () => {
      const deps = createMockDeps();

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('AUTHENTICATION STATUS');
      expect(getAllLogOutput()).toContain('Session is valid');
      expect(getAllLogOutput()).toContain('Test User');
      expect(getAllLogOutput()).toContain('Machine: test-host');
      expect(getAllLogOutput()).toContain('Backend: registered to you');
      expect(deps.backend.query).toHaveBeenCalled();
    });
  });

  describe('machine ownership', () => {
    it('prints registered to you', async () => {
      const deps = createMockDeps();

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Backend: registered to you');
      expect(ownershipCallCount(deps)).toBe(1);
    });

    it('prints registered to another user with the reset command and no owner identity', async () => {
      const deps = createMockDeps();
      (deps.backend.query as ReturnType<typeof vi.fn>).mockImplementation((endpoint: unknown) => {
        if (isOwnershipEndpoint(endpoint)) {
          return Promise.resolve({ state: 'owned_by_another_user' });
        }
        return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
      });

      await authStatus(deps);

      const text = getAllLogOutput();
      expect(text).toContain('Backend: registered to another user');
      expect(text).toContain(
        'Run "chatroom machine reset", then "chatroom machine daemon start --owner-user-id user-1".'
      );
      expect(text).not.toContain('LivelyDeer913');
      expect(text).not.toContain('j17wfnmtk2xeh036tkpbjq4bdd8k511t');
    });

    it('prints not registered on this deployment with the daemon start command', async () => {
      const deps = createMockDeps();
      (deps.backend.query as ReturnType<typeof vi.fn>).mockImplementation((endpoint: unknown) => {
        if (isOwnershipEndpoint(endpoint)) {
          return Promise.resolve({ state: 'not_registered' });
        }
        return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
      });

      await authStatus(deps);

      const text = getAllLogOutput();
      expect(text).toContain('Backend: not registered on this deployment');
      expect(text).toContain('Run "chatroom machine daemon start --owner-user-id user-1".');
    });

    it('prints ownership not checked when the ownership query fails', async () => {
      const deps = createMockDeps();
      (deps.backend.query as ReturnType<typeof vi.fn>).mockImplementation((endpoint: unknown) => {
        if (isOwnershipEndpoint(endpoint)) {
          return Promise.reject(new Error('ownership backend down'));
        }
        return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
      });

      await authStatus(deps);

      const text = getAllLogOutput();
      expect(text).toContain('Session is valid');
      expect(text).toContain('ownership not checked: ownership backend down');
    });

    it('skips the ownership query when the session is invalid', async () => {
      const deps = createMockDeps({
        backend: {
          query: vi.fn().mockResolvedValue({ valid: false, reason: 'Session expired' }),
        },
      });

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Session is invalid');
      expect(getAllLogOutput()).toContain('ownership not checked: session is not valid');
      expect(ownershipCallCount(deps)).toBe(0);
    });

    it('does not call the ownership query when no local machine exists', async () => {
      const deps = createMockDeps({
        loadMachineConfig: vi.fn().mockResolvedValue(null),
      });

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Session is valid');
      expect(getAllLogOutput()).toContain('Machine: not registered');
      expect(getAllLogOutput()).toContain('chatroom machine daemon start');
      expect(ownershipCallCount(deps)).toBe(0);
    });
  });

  describe('error', () => {
    it('handles invalid session gracefully', async () => {
      const deps = createMockDeps({
        backend: {
          query: vi.fn().mockResolvedValue({ valid: false, reason: 'Session expired' }),
        },
      });

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Session is invalid');
      expect(getAllLogOutput()).toContain('Session expired');
      expect(getAllLogOutput()).toContain('chatroom auth login');
    });

    it('handles validation query failure gracefully', async () => {
      const deps = createMockDeps({
        backend: {
          query: vi.fn().mockRejectedValue(new Error('Network error')),
        },
      });

      await authStatus(deps);

      expect(getAllLogOutput()).toContain('Could not validate session');
      expect(getAllLogOutput()).toContain('Network error');
    });
  });
});
