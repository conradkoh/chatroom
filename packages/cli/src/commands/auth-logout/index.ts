/**
 * Auth logout command
 * Revokes the server session, then clears CLI authentication
 * Phase 5: Migrated to Effect-TS services with typed error handling.
 */

import { Effect, Layer } from 'effect';

import { AuthLogoutService } from './auth-logout-service.js';
import type { AuthLogoutDeps } from './deps.js';
import { api } from '../../api.js';
import {
  clearAuthData,
  getAuthFilePath,
  getSessionId,
  isAuthenticated,
} from '../../infrastructure/auth/storage.js';
import { getConvexClient } from '../../infrastructure/convex/client.js';
import { BackendService, BackendServiceLive } from '../../infrastructure/services/index.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { AuthLogoutDeps } from './deps.js';

// ─── Domain errors ─────────────────────────────────────────────────────────

export type AuthLogoutError =
  { readonly _tag: 'ClearFailed' } | { readonly _tag: 'RevokeFailed'; readonly cause: Error };

/** What `cliAuth.revokeOwnSession` returns. */
interface RevokeOwnSessionResult {
  success: true;
  revoked: boolean;
}

// ─── Default Deps Factory ──────────────────────────────────────────────────

function createDefaultDeps(): AuthLogoutDeps {
  return {
    backend: {
      mutation: async (endpoint, args) => {
        const client = await getConvexClient();
        return client.mutation(endpoint, args);
      },
      query: () => Promise.reject(new Error('queries not used in auth-logout')),
    },
    session: {
      isAuthenticated,
      clearAuthData,
      getAuthFilePath,
      getSessionId,
    },
  };
}

/**
 * Build Effect Layer from AuthLogoutDeps (for backward-compat with tests)
 */
function layerFromDeps(deps: AuthLogoutDeps): Layer.Layer<AuthLogoutService | BackendService> {
  return Layer.mergeAll(
    Layer.succeed(AuthLogoutService, {
      isAuthenticated: () => Effect.promise(() => deps.session.isAuthenticated()),
      clearAuthData: () => Effect.promise(() => deps.session.clearAuthData()),
      getAuthFilePath: () => Effect.sync(() => deps.session.getAuthFilePath()),
      getSessionId: () => Effect.promise(() => deps.session.getSessionId()),
    }),
    BackendServiceLive({
      mutation: deps.backend.mutation,
      query: deps.backend.query,
    })
  );
}

// ─── Effect Programs ───────────────────────────────────────────────────────

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * The server session is revoked before the local file is cleared, so a failed
 * revoke keeps the token available for a retry.
 */
// fallow-ignore-next-line unused-export
export const authLogoutEffect = (): Effect.Effect<
  void,
  AuthLogoutError,
  AuthLogoutService | BackendService
> =>
  Effect.gen(function* () {
    const authService = yield* AuthLogoutService;
    const backend = yield* BackendService;

    // Check if authenticated
    const authenticated = yield* authService.isAuthenticated();

    if (!authenticated) {
      // Not an error, just informational
      yield* Effect.sync(() => {
        console.log(`ℹ️  Not currently authenticated.`);
      });
      return;
    }

    // Revoke the server session before clearing the local token. A failure keeps
    // the file so the user can retry once the backend is reachable.
    const sessionId = yield* authService.getSessionId();
    if (sessionId) {
      yield* backend
        .mutation<RevokeOwnSessionResult>(api.cliAuth.revokeOwnSession, { sessionId })
        .pipe(Effect.mapError((cause): AuthLogoutError => ({ _tag: 'RevokeFailed', cause })));
    }

    // Clear auth data
    const cleared = yield* authService.clearAuthData();

    if (!cleared) {
      return yield* Effect.fail<AuthLogoutError>({ _tag: 'ClearFailed' });
    }

    // Get file path and print success
    const filePath = yield* authService.getAuthFilePath();

    yield* Effect.sync(() => {
      console.log(`✅ Logged out successfully.`);
      console.log(`   Removed: ${filePath}`);
    });
  });

// ─── Error Handlers ────────────────────────────────────────────────────────

/**
 * Maps typed errors to console.error + process.exit(1) effects.
 */
function handleAuthLogoutError(err: AuthLogoutError): Effect.Effect<void> {
  return Effect.sync(() => {
    if (err._tag === 'ClearFailed') {
      console.error(`❌ Failed to clear authentication data.`);
      process.exit(1);
      return;
    }
    console.error(`❌ Could not revoke the server session: ${err.cause.message}`);
    console.error(
      `   The local session was not cleared. Run "chatroom auth logout" again when the backend is reachable.`
    );
    process.exit(1);
  });
}

// ─── Entry Point (public API — unchanged signature) ──────────────────────

export async function authLogout(deps?: AuthLogoutDeps): Promise<void> {
  const d = deps ?? createDefaultDeps();
  const layer = layerFromDeps(d);

  await Effect.runPromise(
    authLogoutEffect().pipe(
      Effect.catch((err) => handleAuthLogoutError(err)),
      Effect.provide(layer)
    )
  );
}
