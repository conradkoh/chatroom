/**
 * auth-login-url Unit Tests
 *
 * The real `requireAuth` gate runs against mocked storage and backend client.
 * The code mutation, clock, and process exit are injected, so every case runs
 * without network calls and without a daemon.
 */
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthLoginUrlDeps } from './deps.js';
import { authLoginUrl } from './index.js';
import { requireAuth } from '../../infrastructure/auth/middleware.js';
import { isAuthenticated, getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';

// ---------------------------------------------------------------------------
// Module Mocks — dependencies of the real `requireAuth` gate
// ---------------------------------------------------------------------------

vi.mock('../../infrastructure/auth/storage.js', () => ({
  isAuthenticated: vi.fn().mockResolvedValue(true),
  getSessionId: vi.fn().mockResolvedValue('session-test-123'),
  getAuthFilePath: vi.fn().mockReturnValue('/home/user/.chatroom/auth.json'),
  getOtherSessionUrls: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('http://localhost:3210'),
  getConvexClient: vi.fn().mockResolvedValue({
    query: vi.fn().mockResolvedValue({ valid: true, userId: 'user-1', userName: 'Test User' }),
    mutation: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../../utils/error-formatting.js', () => ({
  isNetworkError: vi.fn().mockReturnValue(false),
  formatConnectivityError: vi.fn(),
}));

vi.mock('../../api.js', () => ({
  api: {
    auth: { createLoginCode: 'auth:createLoginCode' },
    cliAuth: {
      validateSession: 'cliAuth:validateSession',
      touchSession: 'cliAuth:touchSession',
    },
  },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FIXED_NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const EXPIRES_AT = FIXED_NOW + 60_000;

type MockClient = {
  query: ReturnType<typeof vi.fn>;
  mutation: ReturnType<typeof vi.fn>;
};

async function getMockClient(): Promise<MockClient> {
  return (await vi.mocked(getConvexClient)()) as unknown as MockClient;
}

function createDeps(overrides: Partial<AuthLoginUrlDeps> = {}): AuthLoginUrlDeps {
  return {
    auth: { requireAuth },
    backend: {
      createLoginCode: vi.fn().mockResolvedValue({
        success: true,
        code: 'ABCD1234',
        expiresAt: EXPIRES_AT,
      }),
    },
    process: {
      env: { CHATROOM_WEB_URL: 'http://localhost:3000' },
      exit: vi.fn(),
    },
    now: () => FIXED_NOW,
    formatTime: () => '12:01:00 PM',
    ...overrides,
  };
}

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.clearAllMocks();

  vi.mocked(isAuthenticated).mockResolvedValue(true);
  vi.mocked(getSessionId).mockResolvedValue('session-test-123' as never);
  vi.mocked(getConvexUrl).mockReturnValue('http://localhost:3210');
  vi.mocked(getConvexClient).mockResolvedValue({
    query: vi.fn().mockResolvedValue({ valid: true, userId: 'user-1', userName: 'Test User' }),
    mutation: vi.fn().mockResolvedValue(undefined),
  } as never);

  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    throw new Error(`process.exit:${code}`);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function getAllLogOutput(): string {
  return logSpy.mock.calls.map((call: unknown[]) => (call as string[]).join(' ')).join('\n');
}

function getAllErrorOutput(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => (call as string[]).join(' ')).join('\n');
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

describe('authLoginUrl output', () => {
  it('prints the user, URL, formatted code, expiry, and credential warning in order', async () => {
    const deps = createDeps();

    await authLoginUrl({}, deps);

    expect(logSpy.mock.calls.map((call: unknown[]) => (call as string[])[0])).toEqual([
      '👤 User: Test User',
      '🔗 One-time login URL (valid for 60 seconds):',
      'http://localhost:3000/login/code#code=ABCD-1234',
      'Code: ABCD-1234',
      'Expires: 12:01:00 PM (in 60 seconds)',
      '⚠️  Treat this URL as a password. It works once and expires in 60 seconds.',
      '   Do not paste it into a chat, an issue, or a server log.',
      '   This replaces any other active login code for your account.',
    ]);
    expect(deps.process.exit).not.toHaveBeenCalled();
  });

  it('prints exactly one URL line with --url-only', async () => {
    const deps = createDeps();

    await authLoginUrl({ urlOnly: true }, deps);

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('http://localhost:3000/login/code#code=ABCD-1234');
  });

  it('uses the production webapp for the production Convex URL', async () => {
    vi.mocked(getConvexUrl).mockReturnValue('https://chatroom-cloud.duskfare.com');
    const deps = createDeps({ process: { env: {}, exit: vi.fn() } });

    await authLoginUrl({ urlOnly: true }, deps);

    expect(getAllLogOutput()).toContain('https://chatroom.duskfare.com/login/code#code=ABCD-1234');
  });

  it('collapses a trailing slash in the webapp URL', async () => {
    const deps = createDeps({
      process: { env: { CHATROOM_WEB_URL: 'http://localhost:3000/' }, exit: vi.fn() },
    });

    await authLoginUrl({ urlOnly: true }, deps);

    expect(logSpy).toHaveBeenCalledWith('http://localhost:3000/login/code#code=ABCD-1234');
  });
});

// ---------------------------------------------------------------------------
// Configuration and session failures
// ---------------------------------------------------------------------------

describe('authLoginUrl failures', () => {
  it('exits with the CHATROOM_WEB_URL guidance and creates no code', async () => {
    const deps = createDeps({ process: { env: {}, exit: vi.fn() } });

    await authLoginUrl({}, deps);

    expect(getAllErrorOutput()).toContain('CHATROOM_WEB_URL Required');
    expect(getAllErrorOutput()).not.toContain('Invalid webapp URL');
    expect(deps.process.exit).toHaveBeenCalledWith(1);
    expect(deps.backend.createLoginCode).not.toHaveBeenCalled();
  });

  it('rejects a webapp URL that is not absolute http or https', async () => {
    const deps = createDeps({
      process: { env: { CHATROOM_WEB_URL: 'ftp://localhost:3000' }, exit: vi.fn() },
    });

    await authLoginUrl({}, deps);

    expect(getAllErrorOutput()).toContain('Invalid webapp URL');
    expect(deps.process.exit).toHaveBeenCalledWith(1);
    expect(deps.backend.createLoginCode).not.toHaveBeenCalled();
  });

  it('exits with the login guidance when the CLI is not authenticated', async () => {
    vi.mocked(isAuthenticated).mockResolvedValue(false);
    const deps = createDeps();

    await expect(authLoginUrl({}, deps)).rejects.toThrow('process.exit:1');

    expect(getAllErrorOutput()).toContain('chatroom auth login');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(deps.backend.createLoginCode).not.toHaveBeenCalled();
  });

  it('exits with the login guidance when the session is invalid', async () => {
    const client = await getMockClient();
    client.query.mockResolvedValue({ valid: false, reason: 'Session expired' });
    const deps = createDeps();

    await expect(authLoginUrl({}, deps)).rejects.toThrow('process.exit:1');

    expect(getAllErrorOutput()).toContain('Session invalid - Session expired');
    expect(getAllErrorOutput()).toContain('chatroom auth login');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(deps.backend.createLoginCode).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Backend failures
// ---------------------------------------------------------------------------

describe('authLoginUrl backend errors', () => {
  it('prints the disabled message and exits 1 when login is disabled', async () => {
    const deps = createDeps({
      backend: {
        createLoginCode: vi
          .fn()
          .mockRejectedValue(
            new ConvexError({ code: 'FEATURE_DISABLED', message: 'Login disabled' })
          ),
      },
    });

    await authLoginUrl({}, deps);

    expect(getAllErrorOutput()).toContain('Login is disabled on this deployment.');
    expect(deps.process.exit).toHaveBeenCalledWith(1);
  });

  it('prints the login guidance and exits 1 when the mutation reports UNAUTHORIZED', async () => {
    const deps = createDeps({
      backend: {
        createLoginCode: vi.fn().mockRejectedValue(
          new ConvexError({
            code: 'UNAUTHORIZED',
            message: 'You must be logged in to generate a login code',
          })
        ),
      },
    });

    await authLoginUrl({}, deps);

    expect(getAllErrorOutput()).toContain('Session invalid');
    expect(getAllErrorOutput()).toContain('chatroom auth login');
    expect(deps.process.exit).toHaveBeenCalledWith(1);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('prints the backend message and exits 1 on an unexpected error', async () => {
    const deps = createDeps({
      backend: {
        createLoginCode: vi.fn().mockRejectedValue(new Error('backend down')),
      },
    });

    await authLoginUrl({}, deps);

    expect(getAllErrorOutput()).toContain('Failed to create a login URL: backend down');
    expect(deps.process.exit).toHaveBeenCalledWith(1);
  });
});
