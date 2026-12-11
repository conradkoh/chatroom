/**
 * Auth Logout Effect Pipeline Tests
 *
 * Tests the pure Effect pipelines using test layers.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { Cause, Effect, Layer } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { AuthLogoutService } from './auth-logout-service.js';
import { authLogoutEffect, type AuthLogoutError } from './index.js';
import { BackendServiceLive } from '../../infrastructure/services/index.js';

// ─── Test Helpers ──────────────────────────────────────────────────────────

const SESSION_ID = 'cli-session-1' as SessionId;

/** Create a test auth logout service with configurable responses */
function makeTestAuthLogout(config: {
  isAuthenticated?: boolean | undefined;
  clearAuthData?: boolean | undefined;
  authFilePath?: string | undefined;
  sessionId?: SessionId | null | undefined;
}) {
  return Layer.succeed(AuthLogoutService, {
    isAuthenticated: vi.fn(() =>
      Effect.succeed(config.isAuthenticated !== undefined ? config.isAuthenticated : true)
    ),
    clearAuthData: vi.fn(() =>
      Effect.succeed(config.clearAuthData !== undefined ? config.clearAuthData : true)
    ),
    getAuthFilePath: vi.fn(() => Effect.succeed(config.authFilePath ?? '/tmp/chatroom-auth.json')),
    getSessionId: vi.fn(() =>
      Effect.succeed(config.sessionId !== undefined ? config.sessionId : SESSION_ID)
    ),
  });
}

/** A backend layer whose mutation resolves or rejects. */
function makeTestBackend(mutation: () => Promise<unknown>) {
  return BackendServiceLive({ mutation, query: () => Promise.reject(new Error('unused')) });
}

function testLayer(
  auth: ReturnType<typeof makeTestAuthLogout>,
  backend: ReturnType<typeof makeTestBackend>
) {
  return Layer.mergeAll(auth, backend);
}

function readError(cause: Cause.Cause<unknown>): AuthLogoutError | null {
  return Cause.findErrorOption(cause).pipe((option) =>
    option._tag === 'Some' ? (option.value as AuthLogoutError) : null
  );
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('authLogoutEffect', () => {
  test('succeeds when authenticated, revoked and cleared successfully', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true, revoked: true });
    const layer = testLayer(makeTestAuthLogout({}), makeTestBackend(mutation));

    const exit = await Effect.runPromiseExit(authLogoutEffect().pipe(Effect.provide(layer)));

    expect(exit._tag).toBe('Success');
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0]?.[1]).toEqual({ sessionId: SESSION_ID });
  });

  test('succeeds with info message when not authenticated', async () => {
    const mutation = vi.fn();
    const layer = testLayer(
      makeTestAuthLogout({ isAuthenticated: false }),
      makeTestBackend(mutation)
    );

    const exit = await Effect.runPromiseExit(authLogoutEffect().pipe(Effect.provide(layer)));

    expect(exit._tag).toBe('Success');
    expect(mutation).not.toHaveBeenCalled();
  });

  test('fails with ClearFailed when clearAuthData returns false', async () => {
    const layer = testLayer(
      makeTestAuthLogout({ isAuthenticated: true, clearAuthData: false }),
      makeTestBackend(vi.fn().mockResolvedValue({ success: true, revoked: true }))
    );

    const exit = await Effect.runPromiseExit(authLogoutEffect().pipe(Effect.provide(layer)));

    expect(exit._tag).toBe('Failure');
    if (exit._tag === 'Failure') expect(readError(exit.cause)?._tag).toBe('ClearFailed');
  });

  test('fails with RevokeFailed when the backend rejects', async () => {
    const layer = testLayer(
      makeTestAuthLogout({ isAuthenticated: true }),
      makeTestBackend(vi.fn().mockRejectedValue(new Error('offline')))
    );

    const exit = await Effect.runPromiseExit(authLogoutEffect().pipe(Effect.provide(layer)));

    expect(exit._tag).toBe('Failure');
    if (exit._tag === 'Failure') {
      const error = readError(exit.cause);
      expect(error?._tag).toBe('RevokeFailed');
      if (error?._tag === 'RevokeFailed') expect(error.cause.message).toBe('offline');
    }
  });

  test('skips the backend call when no session id is stored', async () => {
    const mutation = vi.fn();
    const layer = testLayer(
      makeTestAuthLogout({ isAuthenticated: true, sessionId: null }),
      makeTestBackend(mutation)
    );

    const exit = await Effect.runPromiseExit(authLogoutEffect().pipe(Effect.provide(layer)));

    expect(exit._tag).toBe('Success');
    expect(mutation).not.toHaveBeenCalled();
  });
});
