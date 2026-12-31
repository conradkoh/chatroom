// Pre-existing duplication only: openBrowser mirrors apps/local/src/open-browser.ts,
// and two poll-status blocks repeat their lines. Neither is introduced here.
// fallow-ignore-file code-duplication
/**
 * Auth login command
 * Implements device authorization flow for CLI authentication.
 * Phase 10: Migrated to Effect-TS services with typed error handling.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { Effect, Layer } from 'effect';

import { AuthLoginEnvService } from './auth-login-service.js';
import type { AuthLoginDeps } from './deps.js';
import { api } from '../../api.js';
import {
  checkSessionOwner,
  formatOwnerMismatchLines,
  type SessionValidation,
} from '../../infrastructure/auth/owner-check.js';
import {
  saveAuthData,
  getDeviceName,
  getCliVersion,
  isAuthenticated,
  getAuthFilePath,
  getSessionId,
} from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import { BackendService, BackendServiceLive } from '../../infrastructure/services/index.js';
import { formatConnectivityError } from '../../utils/error-formatting.js';
import { sanitizeForTerminal } from '../../utils/terminal-safety.js';
import { getWebAppUrl, PRODUCTION_CONVEX_URL } from '../auth-shared/web-app-url.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { AuthLoginDeps } from './deps.js';

// ─── Domain errors ─────────────────────────────────────────────────────────

export type AuthLoginError =
  | { readonly _tag: 'AlreadyAuthenticated' }
  | { readonly _tag: 'DeviceSessionCreateFailed'; readonly cause: Error }
  | { readonly _tag: 'LoginTimeout' }
  | { readonly _tag: 'SaveFailed'; readonly cause: Error }
  | {
      readonly _tag: 'OwnerMismatch';
      readonly expectedUserId: string;
      readonly actualUserId: string;
      readonly actualUserName?: string | undefined;
    }
  | { readonly _tag: 'NewSessionInvalid'; readonly reason: string }
  | { readonly _tag: 'OwnerCheckUnavailable'; readonly cause: Error };

// Poll interval for checking auth status
const AUTH_POLL_INTERVAL_MS = 2000;

export interface AuthLoginOptions {
  force?: boolean | undefined;
  ownerUserId: string;
}

/**
 * Open URL in the default browser (production implementation)
 */
async function openBrowser(url: string): Promise<void> {
  const { spawn } = await import('node:child_process');

  const platform = process.platform;

  try {
    if (platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      // Linux and others
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // If opening browser fails, user can manually visit the URL
    console.log(`\n⚠️  Could not open browser automatically.`);
    console.log(`   Please visit the URL manually.`);
  }
}

/**
 * Create the default production dependencies.
 */
export function createDefaultDeps(): AuthLoginDeps {
  return {
    backend: {
      mutation: async (endpoint, args) => {
        const client = await getConvexClient();
        return client.mutation(endpoint, args);
      },
      query: async (endpoint, args) => {
        const client = await getConvexClient();
        return client.query(endpoint, args);
      },
    },
    auth: {
      isAuthenticated,
      getAuthFilePath,
      saveAuthData,
      getDeviceName,
      getCliVersion,
      getSessionId,
    },
    browser: {
      open: openBrowser,
    },
    clock: {
      now: () => Date.now(),
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    process: {
      env: process.env as Record<string, string | undefined>,
      platform: process.platform,
      exit: (code) => process.exit(code),
      stdoutWrite: (text) => process.stdout.write(text),
    },
  };
}

// ─── Layer Factory ─────────────────────────────────────────────────────────

/**
 * Build Effect layers from AuthLoginDeps (backward-compat bridge for existing entry point).
 */
function layerFromDeps(deps: AuthLoginDeps): Layer.Layer<BackendService | AuthLoginEnvService> {
  return Layer.mergeAll(
    BackendServiceLive({
      mutation: deps.backend.mutation,
      query: deps.backend.query,
    }),
    Layer.succeed(AuthLoginEnvService, {
      isAuthenticated: () => Effect.promise(() => deps.auth.isAuthenticated()),
      getAuthFilePath: () => Effect.sync(() => deps.auth.getAuthFilePath()),
      saveAuthData: (data) =>
        Effect.tryPromise({
          try: () => deps.auth.saveAuthData(data),
          catch: (e) => (e instanceof Error ? e : new Error(String(e))),
        }),
      getDeviceName: () => Effect.promise(() => deps.auth.getDeviceName()),
      getCliVersion: () => Effect.sync(() => deps.auth.getCliVersion()),
      getSessionId: () => Effect.promise(() => deps.auth.getSessionId()),
      openBrowser: (url) => Effect.promise(() => deps.browser.open(url)),
      now: () => Effect.sync(() => deps.clock.now()),
      delay: (ms) => Effect.promise(() => deps.clock.delay(ms)),
      env: () => Effect.sync(() => deps.process.env),
      stdoutWrite: (text) =>
        Effect.sync(() => {
          deps.process.stdoutWrite(text);
        }),
    })
  );
}

// ─── Effect Program ────────────────────────────────────────────────────────

/**
 * Pure Effect program — no process.exit inside.
 * All errors are typed; caller (handleAuthLoginError) decides how to handle them.
 */
// fallow-ignore-next-line unused-export, complexity
export const authLoginEffect = (
  options: AuthLoginOptions
): Effect.Effect<void, AuthLoginError, BackendService | AuthLoginEnvService> =>
  // fallow-ignore-next-line complexity
  Effect.gen(function* () {
    const envService = yield* AuthLoginEnvService;
    const backend = yield* BackendService;

    // 1. Check if already authenticated (skip if force)
    const authenticated = yield* envService.isAuthenticated();
    if (authenticated && !options.force) {
      const sessionId = yield* envService.getSessionId();
      if (sessionId) {
        const authFilePath = yield* envService.getAuthFilePath();

        // The backend must prove who owns the stored credential. Fail closed
        // when the backend is unreachable; never trust the local file alone.
        const validated = yield* backend
          .query<SessionValidation>(api.cliAuth.validateSession, { sessionId })
          .pipe(
            Effect.match({
              onSuccess: (validation) => ({ ok: true as const, validation }),
              onFailure: (cause) => ({ ok: false as const, cause }),
            })
          );

        if (!validated.ok) {
          yield* Effect.sync(() => {
            formatConnectivityError(validated.cause, getConvexUrl());
            console.error(`   No credentials were changed.`);
            console.error(
              `\n   Retry: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
            );
          });
          return yield* Effect.fail<AuthLoginError>({
            _tag: 'OwnerCheckUnavailable',
            cause: validated.cause,
          });
        }

        const check = checkSessionOwner(validated.validation, options.ownerUserId);
        if (check.ok) {
          console.log(`✅ Already authenticated.`);
          console.log(`   Auth file: ${authFilePath}`);
          console.log(`\n   Use --force to re-authenticate.`);
          return yield* Effect.fail<AuthLoginError>({ _tag: 'AlreadyAuthenticated' });
        }
        if (check.kind === 'owner-mismatch') {
          yield* Effect.sync(() => {
            for (const line of formatOwnerMismatchLines(check)) console.error(line);
            console.error(`   The stored credential was not changed.`);
            console.error(`\n   Run: chatroom auth logout`);
            console.error(
              `   Then: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
            );
          });
          return yield* Effect.fail<AuthLoginError>({
            _tag: 'OwnerMismatch',
            expectedUserId: check.expectedUserId,
            actualUserId: check.actualUserId,
            ...(check.actualUserName === undefined ? {} : { actualUserName: check.actualUserName }),
          });
        }
        // check.kind === 'invalid-session': keep the existing re-authenticate
        // warning and fall through to the device flow.
        yield* Effect.sync(() => {
          if (check.kind === 'invalid-session' && check.reason === 'Session expired') {
            console.log(`\n⚠️  Your session has expired. Re-authenticating automatically...`);
          } else if (check.kind === 'invalid-session') {
            console.log(`\n⚠️  Session is no longer valid (${check.reason}). Re-authenticating...`);
          }
        });
      }
    }

    // 2. Get device info
    const deviceName = yield* envService.getDeviceName();
    const cliVersion = yield* envService.getCliVersion();
    const convexUrl = getConvexUrl();

    yield* Effect.sync(() => {
      console.log(`\n${'═'.repeat(50)}`);
      console.log(`🔐 CHATROOM CLI AUTHENTICATION`);
      console.log(`${'═'.repeat(50)}`);
      console.log(`\nDevice: ${deviceName}`);
      console.log(`CLI Version: ${cliVersion}`);
      if (convexUrl !== PRODUCTION_CONVEX_URL) {
        console.log(`\n📍 Environment: Custom`);
        console.log(`   Convex URL: ${convexUrl}`);
      }
      console.log(`\n⏳ Creating authentication request...`);
    });

    // 3. Create auth request
    const authRequest = yield* backend
      .mutation<{ requestId: string; expiresAt: number }>(api.cliAuth.createAuthRequest, {
        deviceName,
        cliVersion,
      })
      .pipe(
        Effect.mapError((cause): AuthLoginError => ({ _tag: 'DeviceSessionCreateFailed', cause }))
      );

    const { requestId, expiresAt } = authRequest;

    // 4. Compute web app URL from env
    const envData = yield* envService.env();
    const webAppUrl = yield* Effect.sync(() =>
      getWebAppUrl({ env: envData, exit: (code) => process.exit(code) })
    );

    const nowMs = yield* envService.now();
    yield* Effect.sync(() => {
      const expiresInSeconds = Math.round((expiresAt - nowMs) / 1000);
      console.log(`\n✅ Auth request created`);
      console.log(`   Request ID: ${requestId.substring(0, 8)}...`);
      console.log(`   Expires in: ${expiresInSeconds} seconds`);
    });

    const authUrl = `${webAppUrl}/cli-auth?request=${requestId}`;
    yield* Effect.sync(() => {
      console.log(`\n${'─'.repeat(50)}`);
      console.log(`📱 AUTHORIZATION REQUIRED`);
      console.log(`${'─'.repeat(50)}`);
      console.log(`\nOpening browser for authorization...`);
      console.log(`\nIf the browser doesn't open, visit this URL:`);
      console.log(`\n  ${authUrl}`);
      console.log(`\n${'─'.repeat(50)}`);
    });

    // 5. Open browser
    yield* envService.openBrowser(authUrl);

    yield* Effect.sync(() => {
      console.log(`\n⏳ Waiting for authorization...`);
      console.log(`   (Press Ctrl+C to cancel)\n`);
    });

    // 6. Poll for approval
    const nowForPolls = yield* envService.now();
    const maxPolls = Math.ceil((expiresAt - nowForPolls) / AUTH_POLL_INTERVAL_MS);

    let pollCount = 0;
    let pollingDone = false;

    while (!pollingDone) {
      pollCount++;

      type StatusResponse = { status: string; sessionId?: string | undefined };

      const statusResult = yield* backend
        .query<StatusResponse>(api.cliAuth.getAuthRequestStatus, { requestId })
        .pipe(
          Effect.catch((e) => {
            const err = e instanceof Error ? e : new Error(String(e));
            console.error(`\n⚠️  Error polling for authorization: ${err.message}`);
            return Effect.succeed({ status: 'error', sessionId: undefined } as StatusResponse);
          })
        );

      if (statusResult.status === 'approved' && statusResult.sessionId) {
        const authFilePath = yield* envService.getAuthFilePath();

        // Prove the approved session belongs to the expected owner before
        // saving anything. A mismatch, an invalid session, or an unreachable
        // backend blocks saving the new credential.
        const validatedNew = yield* backend
          .query<SessionValidation>(api.cliAuth.validateSession, {
            sessionId: statusResult.sessionId as unknown as SessionId,
          })
          .pipe(
            Effect.match({
              onSuccess: (validation) => ({ ok: true as const, validation }),
              onFailure: (cause) => ({ ok: false as const, cause }),
            })
          );

        if (!validatedNew.ok) {
          yield* Effect.sync(() => {
            formatConnectivityError(validatedNew.cause, getConvexUrl());
            console.error(`   Credentials were not saved.`);
            console.error(
              `\n   Run: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
            );
          });
          return yield* Effect.fail<AuthLoginError>({
            _tag: 'OwnerCheckUnavailable',
            cause: validatedNew.cause,
          });
        }

        const newCheck = checkSessionOwner(validatedNew.validation, options.ownerUserId);
        if (!newCheck.ok && newCheck.kind === 'owner-mismatch') {
          yield* Effect.sync(() => {
            for (const line of formatOwnerMismatchLines(newCheck)) console.error(line);
            console.error(`   The browser approved a different account.`);
            console.error(`   Credentials were not saved.`);
            console.error(
              `\n   Sign in to the browser as ${sanitizeForTerminal(options.ownerUserId)}, then run:`
            );
            console.error(
              `   chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
            );
          });
          return yield* Effect.fail<AuthLoginError>({
            _tag: 'OwnerMismatch',
            expectedUserId: newCheck.expectedUserId,
            actualUserId: newCheck.actualUserId,
            ...(newCheck.actualUserName === undefined
              ? {}
              : { actualUserName: newCheck.actualUserName }),
          });
        }
        if (!newCheck.ok) {
          yield* Effect.sync(() => {
            console.error(`❌ The approved session is not valid: ${newCheck.reason}`);
            console.error(`   Credentials were not saved.`);
            console.error(
              `\n   Run: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
            );
          });
          return yield* Effect.fail<AuthLoginError>({
            _tag: 'NewSessionInvalid',
            reason: newCheck.reason,
          });
        }

        // Save auth data
        yield* envService
          .saveAuthData({
            sessionId: statusResult.sessionId as unknown as SessionId,
            createdAt: new Date().toISOString(),
            deviceName,
            cliVersion,
          })
          .pipe(Effect.mapError((cause): AuthLoginError => ({ _tag: 'SaveFailed', cause })));

        yield* Effect.sync(() => {
          console.log(`\n${'═'.repeat(50)}`);
          console.log(`✅ AUTHENTICATION SUCCESSFUL`);
          console.log(`${'═'.repeat(50)}`);
          console.log(`\nSession stored at: ${authFilePath}`);
          console.log(`\nYou can now use chatroom commands.`);
        });

        pollingDone = true;
        break;
      }

      if (statusResult.status === 'denied') {
        yield* Effect.sync(() => {
          console.log(`\n❌ Authorization denied by user.`);
        });
        return yield* Effect.fail<AuthLoginError>({ _tag: 'LoginTimeout' });
      }

      if (statusResult.status === 'expired' || statusResult.status === 'not_found') {
        yield* Effect.sync(() => {
          console.log(`\n❌ Authorization request expired.`);
          console.log(
            `   Please try again: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
          );
        });
        return yield* Effect.fail<AuthLoginError>({ _tag: 'LoginTimeout' });
      }

      // Still pending — periodic progress update
      if (pollCount % 5 === 0) {
        const remainingMs = yield* envService.now();
        const remainingSeconds = Math.round((expiresAt - remainingMs) / 1000);
        yield* envService.stdoutWrite(`\r   Waiting... (${remainingSeconds}s remaining)   `);
      }

      if (pollCount >= maxPolls) {
        yield* Effect.sync(() => {
          console.log(`\n❌ Authorization request expired.`);
          console.log(
            `   Please try again: chatroom auth login --owner-user-id ${sanitizeForTerminal(options.ownerUserId)}`
          );
        });
        return yield* Effect.fail<AuthLoginError>({ _tag: 'LoginTimeout' });
      }

      yield* envService.delay(AUTH_POLL_INTERVAL_MS);
    }
  });

// ─── Error Handler ─────────────────────────────────────────────────────────

/**
 * Maps typed errors to console output + process.exit(1).
 * This is the ONLY place process.exit is called in the Effect pipeline.
 */
function handleAuthLoginError(err: AuthLoginError): Effect.Effect<void> {
  return Effect.sync(() => {
    if (err._tag === 'AlreadyAuthenticated') {
      // Message already printed in authLoginEffect — just return
      return;
    }
    if (err._tag === 'DeviceSessionCreateFailed') {
      console.error(`\n❌ Failed to create authentication request: ${err.cause.message}`);
      process.exit(1);
    }
    if (err._tag === 'LoginTimeout') {
      // Message already printed in authLoginEffect — just exit
      process.exit(1);
    }
    if (err._tag === 'SaveFailed') {
      console.error(`\n❌ Failed to save authentication data: ${err.cause.message}`);
      process.exit(1);
    }
    if (
      err._tag === 'OwnerMismatch' ||
      err._tag === 'NewSessionInvalid' ||
      err._tag === 'OwnerCheckUnavailable'
    ) {
      // Message already printed in authLoginEffect — just exit.
      process.exit(1);
    }
  });
}

// ─── Entry Point (public API — unchanged signature) ──────────────────────

export async function authLogin(options: AuthLoginOptions, deps?: AuthLoginDeps): Promise<void> {
  const d = deps ?? createDefaultDeps();
  const layer = layerFromDeps(d);

  await Effect.runPromise(
    authLoginEffect(options).pipe(
      Effect.catch((err) => handleAuthLoginError(err)),
      Effect.provide(layer)
    )
  );
}
