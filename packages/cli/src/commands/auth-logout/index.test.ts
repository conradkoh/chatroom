/**
 * auth-logout Unit Tests
 *
 * Tests the auth-logout command using injected dependencies.
 * Covers: revoke-before-clear, revoke failure, clear failure, success.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthLogoutDeps } from './deps.js';
import { authLogout } from './index.js';
import { api } from '../../api.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SESSION_ID = 'cli-session-1' as SessionId;
const AUTH_PATH = '/home/user/.chatroom/auth.jsonc';

function createMockDeps(overrides?: Partial<AuthLogoutDeps>): AuthLogoutDeps {
  return {
    backend: {
      mutation: vi.fn().mockResolvedValue({ success: true, revoked: true }),
      query: vi.fn(),
    },
    session: {
      isAuthenticated: vi.fn().mockResolvedValue(true),
      clearAuthData: vi.fn().mockResolvedValue(true),
      getAuthFilePath: vi.fn().mockReturnValue(AUTH_PATH),
      getSessionId: vi.fn().mockResolvedValue(SESSION_ID),
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

let exitSpy: any;
let logSpy: any;
let errorSpy: any;

beforeEach(() => {
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function getAllLogOutput(): string {
  return logSpy.mock.calls.map((c: unknown[]) => (c as string[]).join(' ')).join('\n');
}

function getAllErrorOutput(): string {
  return errorSpy.mock.calls.map((c: unknown[]) => (c as string[]).join(' ')).join('\n');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('authLogout', () => {
  describe('server revocation', () => {
    it('revokes the stored session before it clears the file', async () => {
      const order: string[] = [];
      const deps = createMockDeps({
        backend: {
          mutation: vi.fn(async () => {
            order.push('revoke');
            return { success: true, revoked: true };
          }),
          query: vi.fn(),
        },
        session: {
          isAuthenticated: vi.fn().mockResolvedValue(true),
          clearAuthData: vi.fn(async () => {
            order.push('clear');
            return true;
          }),
          getAuthFilePath: vi.fn().mockReturnValue(AUTH_PATH),
          getSessionId: vi.fn().mockResolvedValue(SESSION_ID),
        },
      });

      await authLogout(deps);

      expect(deps.backend.mutation).toHaveBeenCalledWith(api.cliAuth.revokeOwnSession, {
        sessionId: SESSION_ID,
      });
      expect(order).toEqual(['revoke', 'clear']);
      expect(exitSpy).not.toHaveBeenCalled();
    });

    it('preserves the local session and exits 1 when revocation fails', async () => {
      const deps = createMockDeps({
        backend: {
          mutation: vi.fn().mockRejectedValue(new Error('backend unreachable')),
          query: vi.fn(),
        },
      });

      await authLogout(deps);

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(deps.session.clearAuthData).not.toHaveBeenCalled();
      expect(getAllErrorOutput()).toContain('backend unreachable');
      expect(getAllErrorOutput()).toContain('was not cleared');
    });

    it('still clears when the session was already revoked', async () => {
      const deps = createMockDeps({
        backend: {
          mutation: vi.fn().mockResolvedValue({ success: true, revoked: false }),
          query: vi.fn(),
        },
      });

      await authLogout(deps);

      expect(exitSpy).not.toHaveBeenCalled();
      expect(deps.session.clearAuthData).toHaveBeenCalledTimes(1);
      expect(getAllLogOutput()).toContain('Logged out successfully');
    });

    it('does not call the backend when the local file is absent', async () => {
      const deps = createMockDeps({
        session: {
          isAuthenticated: vi.fn().mockResolvedValue(false),
          clearAuthData: vi.fn(),
          getAuthFilePath: vi.fn(),
          getSessionId: vi.fn(),
        },
      });

      await authLogout(deps);

      expect(deps.backend.mutation).not.toHaveBeenCalled();
      expect(deps.session.clearAuthData).not.toHaveBeenCalled();
      expect(getAllLogOutput()).toContain('Not currently authenticated');
    });
  });

  describe('clear failures', () => {
    it('exits with code 1 when clearAuthData fails', async () => {
      const deps = createMockDeps({
        session: {
          isAuthenticated: vi.fn().mockResolvedValue(true),
          clearAuthData: vi.fn().mockResolvedValue(false),
          getAuthFilePath: vi.fn().mockReturnValue(AUTH_PATH),
          getSessionId: vi.fn().mockResolvedValue(SESSION_ID),
        },
      });

      await authLogout(deps);

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(getAllErrorOutput()).toContain('Failed to clear authentication data');
    });
  });

  describe('success', () => {
    it('logs success when authenticated, revoked and cleared', async () => {
      const deps = createMockDeps();

      await authLogout(deps);

      expect(exitSpy).not.toHaveBeenCalled();
      expect(getAllLogOutput()).toContain('Logged out successfully');
      expect(getAllLogOutput()).toContain(AUTH_PATH);
    });
  });
});
