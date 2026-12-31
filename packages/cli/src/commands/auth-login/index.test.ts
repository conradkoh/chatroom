/**
 * auth-login Unit Tests
 *
 * Tests the authLogin command with all external dependencies injected.
 * Browser, auth storage, backend, clock, and process are all stubbed
 * so the tests run without network calls or browser launches.
 */

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import type { AuthLoginDeps } from './deps.js';
import { authLogin } from './index.js';
import { api } from '../../api.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';

// ---------------------------------------------------------------------------
// Module Mocks — getConvexUrl is a module-level import used by authLogin
// ---------------------------------------------------------------------------

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('http://localhost:3210'),
  getConvexClient: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockDeps(overrides?: Partial<AuthLoginDeps>): AuthLoginDeps {
  return {
    backend: {
      mutation: vi.fn().mockResolvedValue({
        requestId: 'req-abc-123',
        expiresAt: Date.now() + 60_000,
      }),
      query: vi.fn().mockImplementation((endpoint: unknown) => {
        if (
          getFunctionName(endpoint as never) ===
          getFunctionName(api.cliAuth.validateSession as never)
        ) {
          return Promise.resolve({ valid: true, userId: 'user-1' });
        }
        return Promise.resolve({ status: 'approved', sessionId: 'session-xyz' });
      }),
    },
    auth: {
      isAuthenticated: vi.fn().mockResolvedValue(false),
      getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.json'),
      saveAuthData: vi.fn().mockResolvedValue(undefined),
      getDeviceName: vi.fn().mockResolvedValue('test-host (darwin)'),
      getCliVersion: vi.fn().mockReturnValue('1.0.0-test'),
      getSessionId: vi.fn().mockResolvedValue('existing-session-id'),
    },
    browser: {
      open: vi.fn().mockResolvedValue(undefined),
    },
    clock: {
      now: vi.fn().mockReturnValue(Date.now()),
      delay: vi.fn().mockResolvedValue(undefined),
    },
    process: {
      env: { CHATROOM_WEB_URL: 'http://localhost:3000' },
      platform: 'darwin',
      exit: vi.fn(),
      stdoutWrite: vi.fn().mockReturnValue(true),
    },
    ...overrides,
  };
}

let logSpy: any;

let errorSpy: any;

let exitSpy: any;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getConvexUrl).mockReturnValue('http://localhost:3210');
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function getAllLogOutput(): string {
  return logSpy.mock.calls.map((c: string[]) => c.join(' ')).join('\n');
}

function getAllErrorOutput(): string {
  return errorSpy.mock.calls.map((c: string[]) => c.join(' ')).join('\n');
}

// ---------------------------------------------------------------------------
// authLogin — early exit paths
// ---------------------------------------------------------------------------

describe('authLogin', () => {
  it('returns early when already authenticated and session is valid on backend', async () => {
    const deps = createMockDeps({
      auth: {
        ...createMockDeps().auth,
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getSessionId: vi.fn().mockResolvedValue('existing-session-id'),
      },
      backend: {
        mutation: vi.fn(),
        // First query is validateSession (returns valid), rest are auth status polls
        query: vi.fn().mockResolvedValue({ valid: true, userId: 'user-1' }),
      },
    });

    await authLogin({ force: false, ownerUserId: 'user-1' }, deps);

    expect(getAllLogOutput()).toContain('Already authenticated');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  it('re-authenticates automatically when local session is expired on backend', async () => {
    const deps = createMockDeps({
      auth: {
        ...createMockDeps().auth,
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getSessionId: vi.fn().mockResolvedValue('expired-session-id'),
      },
      backend: {
        // validateSession returns expired, then createAuthRequest, then getAuthRequestStatus
        mutation: vi.fn().mockResolvedValue({
          requestId: 'req-reauth-123',
          expiresAt: Date.now() + 60_000,
        }),
        query: vi
          .fn()
          .mockResolvedValueOnce({ valid: false, reason: 'Session expired' }) // validateSession
          .mockResolvedValueOnce({ status: 'approved', sessionId: 'session-new' }) // poll
          .mockResolvedValueOnce({ valid: true, userId: 'user-1' }), // post-approval owner check
      },
    });

    await authLogin({ force: false, ownerUserId: 'user-1' }, deps);

    // Should warn about expiry then proceed to full login
    expect(getAllLogOutput()).toContain('session has expired');
    expect(deps.backend.mutation).toHaveBeenCalled();
    expect(deps.auth.saveAuthData).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-new' })
    );
  });

  it('fails closed when backend is unreachable on the stored-session path', async () => {
    const deps = createMockDeps({
      auth: {
        ...createMockDeps().auth,
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getSessionId: vi.fn().mockResolvedValue('existing-session-id'),
      },
      backend: {
        mutation: vi.fn(),
        query: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      },
    });

    await authLogin({ force: false, ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllLogOutput()).not.toContain('Already authenticated');
    expect(getAllErrorOutput()).toContain('chatroom auth login --owner-user-id user-1');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
    expect(deps.auth.saveAuthData).not.toHaveBeenCalled();
  });

  it('blocks a stored session owned by another user without changing credentials', async () => {
    const deps = createMockDeps({
      auth: {
        ...createMockDeps().auth,
        isAuthenticated: vi.fn().mockResolvedValue(true),
        getSessionId: vi.fn().mockResolvedValue('existing-session-id'),
      },
      backend: {
        mutation: vi.fn(),
        query: vi.fn().mockResolvedValue({ valid: true, userId: 'user-2', userName: 'Bob' }),
      },
    });

    await authLogin({ force: false, ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllErrorOutput()).toContain('Credential owner mismatch');
    expect(getAllErrorOutput()).toContain('user-2 (Bob)');
    expect(getAllErrorOutput()).toContain('chatroom auth logout');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
    expect(deps.auth.saveAuthData).not.toHaveBeenCalled();
  });

  it('proceeds when already authenticated but force is true', async () => {
    const deps = createMockDeps({
      auth: {
        ...createMockDeps().auth,
        isAuthenticated: vi.fn().mockResolvedValue(true),
      },
      backend: {
        mutation: vi.fn().mockResolvedValue({
          requestId: 'req-abc-123',
          expiresAt: Date.now() + 60_000,
        }),
        query: vi
          .fn()
          .mockResolvedValueOnce({ status: 'approved', sessionId: 'session-forced' })
          .mockResolvedValueOnce({ valid: true, userId: 'user-1' }),
      },
    });

    await authLogin({ force: true, ownerUserId: 'user-1' }, deps);

    // Should proceed to create an auth request (no validateSession call when force=true)
    expect(deps.backend.mutation).toHaveBeenCalled();
  });

  it('proceeds when not authenticated', async () => {
    const deps = createMockDeps();

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(deps.backend.mutation).toHaveBeenCalled();
  });

  // ─── Full login flow ───────────────────────────────────────────────

  it('creates auth request, opens browser, and polls for approval', async () => {
    const deps = createMockDeps();

    await authLogin({ ownerUserId: 'user-1' }, deps);

    // 1. Created auth request
    expect(deps.backend.mutation).toHaveBeenCalledTimes(1);

    // 2. Opened browser with auth URL
    expect(deps.browser.open).toHaveBeenCalledTimes(1);
    const browserUrl = vi.mocked(deps.browser.open).mock.calls[0]?.[0];
    expect(browserUrl).toContain('/cli-auth?request=req-abc-123');

    // 3. Polled for status, then validated the approved session owner
    expect(deps.backend.query).toHaveBeenCalledTimes(2);

    // 4. Saved auth data
    expect(deps.auth.saveAuthData).toHaveBeenCalledTimes(1);
    expect(deps.auth.saveAuthData).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-xyz',
        deviceName: 'test-host (darwin)',
        cliVersion: '1.0.0-test',
      })
    );

    // 5. Logged success
    expect(getAllLogOutput()).toContain('AUTHENTICATION SUCCESSFUL');
  });

  it('polls multiple times until approved', async () => {
    const deps = createMockDeps();
    // First 2 polls return pending, third returns approved
    vi.mocked(deps.backend.query)
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'approved', sessionId: 'session-delayed' })
      .mockResolvedValueOnce({ valid: true, userId: 'user-1' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(deps.backend.query).toHaveBeenCalledTimes(4);
    expect(deps.clock.delay).toHaveBeenCalledTimes(2); // 2 delays between 3 polls
    expect(deps.auth.saveAuthData).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-delayed' })
    );
  });

  it('exits when authorization is denied', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.backend.query).mockResolvedValueOnce({ status: 'denied' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllLogOutput()).toContain('Authorization denied');
    expect(deps.auth.saveAuthData).not.toHaveBeenCalled();
  });

  it('exits when authorization expires', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.backend.query).mockResolvedValueOnce({ status: 'expired' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllLogOutput()).toContain('Authorization request expired');
    expect(deps.auth.saveAuthData).not.toHaveBeenCalled();
  });

  it('exits when auth request is not found', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.backend.query).mockResolvedValueOnce({ status: 'not_found' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllLogOutput()).toContain('Authorization request expired');
  });

  it('exits when max polls reached', async () => {
    const now = Date.now();
    const deps = createMockDeps();
    // expiresAt is very close (only 1 poll allowed: ceil((expiresAt - now) / 2000) = 1)
    vi.mocked(deps.backend.mutation).mockResolvedValue({
      requestId: 'req-short',
      expiresAt: now + 1000,
    });
    vi.mocked(deps.clock.now).mockReturnValue(now);
    // Always return pending
    vi.mocked(deps.backend.query).mockResolvedValue({ status: 'pending' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getAllLogOutput()).toContain('Authorization request expired');
  });

  it('handles poll errors gracefully and continues', async () => {
    const deps = createMockDeps();
    // First poll throws, second succeeds
    vi.mocked(deps.backend.query)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce({ status: 'approved', sessionId: 'session-retry' })
      .mockResolvedValueOnce({ valid: true, userId: 'user-1' });

    await authLogin({ ownerUserId: 'user-1' }, deps);

    expect(deps.backend.query).toHaveBeenCalledTimes(3);
    expect(deps.auth.saveAuthData).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-retry' })
    );
    expect(getAllErrorOutput()).toContain('Network timeout');
  });

  it('logs device info and CLI version', async () => {
    const deps = createMockDeps();

    await authLogin({ ownerUserId: 'user-1' }, deps);

    const logs = getAllLogOutput();
    expect(logs).toContain('test-host (darwin)');
    expect(logs).toContain('1.0.0-test');
  });

  it('shows custom environment info for non-production URL', async () => {
    const deps = createMockDeps();

    await authLogin({ ownerUserId: 'user-1' }, deps);

    const logs = getAllLogOutput();
    expect(logs).toContain('Environment: Custom');
    expect(logs).toContain('http://localhost:3210');
  });

  it('does not show custom environment info for production URL', async () => {
    vi.mocked(getConvexUrl).mockReturnValue('https://chatroom-cloud.duskfare.com');
    const deps = createMockDeps();

    await authLogin({ ownerUserId: 'user-1' }, deps);

    const logs = getAllLogOutput();
    expect(logs).not.toContain('Environment: Custom');
  });
});
