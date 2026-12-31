/**
 * Auth login-url command
 * Creates a one-time URL that signs a browser in as the CLI user.
 *
 * The command reuses the existing login-code flow: it calls
 * `auth.createLoginCode` with the stored CLI session and prints a URL whose
 * fragment carries the code. Opening the URL on `/login/code` verifies the
 * code once and gives the browser its own session.
 *
 * The command needs no daemon, chatroom id, or working directory. It writes
 * the URL and code to stdout only.
 */

import { formatLoginCode } from '@workspace/backend/modules/auth/codeUtils';
import type { SessionId } from 'convex-helpers/server/sessions';

import type { AuthLoginUrlDeps, CreateLoginCodeResult, LoginUrlAuthContext } from './deps.js';
import { api } from '../../api.js';
import { getConvexClient } from '../../infrastructure/convex/client.js';
import { AUTH_LOGIN_HINT } from '../../utils/cli-command-formatting.js';
import { getConvexErrorCode, getErrorMessage } from '../../utils/convex-error.js';
import { buildLoginUrl, getWebAppUrl, isAbsoluteHttpUrl } from '../auth-shared/web-app-url.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { AuthLoginUrlDeps } from './deps.js';

// ─── Options ───────────────────────────────────────────────────────────────

export interface AuthLoginUrlOptions {
  /** Print only the URL, with no user, code, expiry, or warning lines. */
  urlOnly?: boolean | undefined;
}

// ─── Default Deps ──────────────────────────────────────────────────────────

async function createDefaultDeps(): Promise<AuthLoginUrlDeps> {
  const { requireAuth } = await import('../../infrastructure/auth/middleware.js');
  const client = await getConvexClient();

  return {
    auth: {
      requireAuth: async (): Promise<LoginUrlAuthContext> => {
        const context = await requireAuth();
        return { sessionId: context.sessionId, userName: context.userName };
      },
    },
    backend: {
      createLoginCode: (args) =>
        client.mutation(api.auth.createLoginCode, {
          sessionId: args.sessionId as SessionId,
        }),
    },
    process: {
      env: process.env as Record<string, string | undefined>,
      exit: (code) => process.exit(code),
    },
    now: () => Date.now(),
    formatTime: (epochMs) => new Date(epochMs).toLocaleTimeString(),
  };
}

// ─── Helpers ───────────────────────────────────────────────────────────────

async function resolveDeps(deps?: AuthLoginUrlDeps): Promise<AuthLoginUrlDeps> {
  return deps ?? (await createDefaultDeps());
}

function fail(d: AuthLoginUrlDeps, ...lines: string[]): void {
  for (const line of lines) console.error(line);
  d.process.exit(1);
}

/** Resolve the webapp origin before any code exists. */
function resolveWebAppUrl(d: AuthLoginUrlDeps): string | null {
  const webAppUrl = getWebAppUrl({ env: d.process.env, exit: d.process.exit });
  // getWebAppUrl already printed the guidance and exited when the value is missing.
  if (webAppUrl === '') return null;
  if (!isAbsoluteHttpUrl(webAppUrl)) {
    fail(
      d,
      `❌ Invalid webapp URL: ${webAppUrl}`,
      '   CHATROOM_WEB_URL must be an absolute http or https URL.'
    );
    return null;
  }
  return webAppUrl;
}

/** Create the code and map each contract error to its exact copy. */
async function requestLoginCode(
  d: AuthLoginUrlDeps,
  sessionId: string
): Promise<CreateLoginCodeResult | null> {
  try {
    return await d.backend.createLoginCode({ sessionId });
  } catch (error) {
    const code = getConvexErrorCode(error);
    if (code === 'UNAUTHORIZED') {
      // The session was revoked after requireAuth validated it.
      fail(
        d,
        `\n❌ Error: Session invalid - ${getErrorMessage(error)}`,
        `\n   Please re-authenticate:\n   $ ${AUTH_LOGIN_HINT}\n`
      );
    } else if (code === 'FEATURE_DISABLED') {
      fail(d, 'Login is disabled on this deployment.');
    } else {
      fail(d, `❌ Failed to create a login URL: ${getErrorMessage(error)}`);
    }
    return null;
  }
}

/** Print the URL alone, or the human-readable credential block. */
function printLoginUrl(
  d: AuthLoginUrlDeps,
  auth: LoginUrlAuthContext,
  result: CreateLoginCodeResult,
  url: string,
  urlOnly: boolean
): void {
  if (urlOnly) {
    console.log(url);
    return;
  }

  const remainingSeconds = Math.max(0, Math.round((result.expiresAt - d.now()) / 1000));

  console.log(`👤 User: ${auth.userName ?? 'Authenticated user'}`);
  console.log(`🔗 One-time login URL (valid for 60 seconds):`);
  console.log(url);
  console.log(`Code: ${formatLoginCode(result.code)}`);
  console.log(`Expires: ${d.formatTime(result.expiresAt)} (in ${remainingSeconds} seconds)`);
  console.log(`⚠️  Treat this URL as a password. It works once and expires in 60 seconds.`);
  console.log(`   Do not paste it into a chat, an issue, or a server log.`);
  console.log(`   This replaces any other active login code for your account.`);
}

// ─── Entry Point ───────────────────────────────────────────────────────────

/**
 * Create a one-time login URL for the current CLI user and print it.
 *
 * Failures print to stderr and exit with status 1. A missing CHATROOM_WEB_URL
 * or an invalid session exits before any code is created.
 */
export async function authLoginUrl(
  options: AuthLoginUrlOptions = {},
  deps?: AuthLoginUrlDeps
): Promise<void> {
  const d = await resolveDeps(deps);

  // Fails with the existing `chatroom auth login` guidance and exits 1.
  const auth = await d.auth.requireAuth();

  const webAppUrl = resolveWebAppUrl(d);
  if (webAppUrl === null) return;

  const result = await requestLoginCode(d, auth.sessionId);
  if (result === null) return;

  printLoginUrl(d, auth, result, buildLoginUrl(webAppUrl, result.code), options.urlOnly === true);
}
