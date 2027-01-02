/**
 * Auth status command
 * Shows current authentication status and local machine info.
 *
 * The credential facts come from `collectAuthStatusData`, which
 * `machine daemon status` also uses.
 */

import { Effect } from 'effect';

import { AuthSessionService } from './auth-status-service.js';
import type { AuthSessionServiceShape } from './auth-status-service.js';
import type { AuthStatusDeps } from './deps.js';
import { collectAuthStatusData } from './status-data.js';
import type { AuthStatusData } from './status-data.js';
import {
  loadAuthData,
  getAuthFilePath,
  isAuthenticated,
} from '../../infrastructure/auth/storage.js';
import { getConvexClient } from '../../infrastructure/convex/client.js';
import { loadMachineConfig } from '../../infrastructure/machine/index.js';
import { BackendService } from '../../infrastructure/services/index.js';
import type { BackendServiceShape } from '../../infrastructure/services/index.js';
import {
  AUTH_LOGIN_HINT,
  MACHINE_DAEMON_START_HINT,
  MACHINE_RESET_COMMAND,
  formatMachineDaemonStartCommand,
} from '../../utils/cli-command-formatting.js';
import { getVersion } from '../../version.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { AuthStatusDeps } from './deps.js';

// ─── Domain errors ─────────────────────────────────────────────────────────

export type AuthStatusError =
  | { readonly _tag: 'NotAuthenticated' }
  | { readonly _tag: 'SessionLoadError'; readonly cause: Error }
  | { readonly _tag: 'BackendError'; readonly cause: Error };

/**
 * Render the ownership state as user-facing lines.
 *
 * The switch is exhaustive over the ownership union. The trailing return keeps
 * an unexpected state visible instead of reporting it as "not registered".
 */
function formatMachineOwnershipLines(data: AuthStatusData, daemonStartCommand: string): string[] {
  switch (data.machineOwnership) {
    case 'owned':
      return ['   Backend: registered to you'];
    case 'owned_by_another_user':
      return [
        '   Backend: registered to another user',
        `   Run "${MACHINE_RESET_COMMAND}", then "${daemonStartCommand}".`,
      ];
    case 'not_registered':
      return ['   Backend: not registered on this deployment', `   Run "${daemonStartCommand}".`];
    default:
      return ['   ⚠️  Backend: ownership state is not recognised'];
  }
}

// ─── Default Deps Factory ──────────────────────────────────────────────────

export async function createDefaultAuthStatusDeps(): Promise<AuthStatusDeps> {
  const client = await getConvexClient();
  return {
    backend: {
      query: (endpoint, args) => client.query(endpoint, args),
    },
    session: {
      loadAuthData,
      getAuthFilePath,
      isAuthenticated,
    },
    getVersion,
    loadMachineConfig,
  };
}

// ─── Text output ───────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
function printAuthStatus(data: AuthStatusData): void {
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`🔐 AUTHENTICATION STATUS`);
  console.log(`${'═'.repeat(50)}`);

  if (data.loadError !== null) return;

  if (!data.authenticated) {
    console.log(`\n❌ Not authenticated`);
    console.log(`\n   Run: ${AUTH_LOGIN_HINT}`);
    return;
  }

  console.log(`\n📁 Auth file: ${data.authFilePath ?? ''}`);
  console.log(`📅 Created: ${data.createdAt ?? ''}`);
  if (data.deviceName) {
    console.log(`💻 Device: ${data.deviceName}`);
  }
  console.log(`📦 CLI Version: ${data.cliVersion}`);
  console.log(`\n⏳ Validating session...`);

  if (data.session === 'unavailable') {
    console.log(`\n⚠️  Could not validate session: ${data.reason ?? ''}`);
    console.log(`   Session may still be valid. Try running a command.`);
    return;
  }

  if (data.session === 'valid') {
    console.log(`\n✅ Session is valid`);
    if (data.userName) {
      console.log(`👤 User: ${data.userName}`);
    }
  } else {
    console.log(`\n❌ Session is invalid: ${data.reason ?? ''}`);
    console.log(`\n   Run: ${AUTH_LOGIN_HINT}`);
  }

  const daemonStartCommand =
    data.session === 'valid' && data.userId !== null
      ? formatMachineDaemonStartCommand(data.userId)
      : MACHINE_DAEMON_START_HINT;

  if (data.machineId === null) {
    console.log(`\n🖥️  Machine: not registered`);
    console.log(`   Run \`${daemonStartCommand}\` to register this machine.`);
    return;
  }

  console.log(`\n🖥️  Machine: ${data.machineHostname ?? ''}`);
  console.log(`   ID: ${data.machineId}`);
  if (data.availableHarnesses.length > 0) {
    console.log(`   Harnesses: ${data.availableHarnesses.join(', ')}`);
  }
  if (data.ownershipError !== null) {
    console.log(`   ⚠️  Backend: ownership not checked: ${data.ownershipError}`);
    return;
  }
  for (const line of formatMachineOwnershipLines(data, daemonStartCommand)) {
    console.log(line);
  }
}

// ─── Effect Programs ───────────────────────────────────────────────────────

function authStatusDepsFromServices(
  backend: BackendServiceShape,
  authSession: AuthSessionServiceShape
): AuthStatusDeps {
  return {
    backend: {
      query: (endpoint, args) => Effect.runPromise(backend.query(endpoint, args)),
    },
    session: {
      loadAuthData: () => Effect.runPromise(authSession.loadAuthData()),
      getAuthFilePath: () => Effect.runSync(authSession.getAuthFilePath()),
      isAuthenticated: () => Effect.runPromise(authSession.isAuthenticated()),
    },
    getVersion: () => Effect.runSync(authSession.getVersion()),
    loadMachineConfig: () => Effect.runPromise(authSession.loadMachineConfig()),
  };
}

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * All errors are typed; caller decides how to handle them.
 */
// fallow-ignore-next-line complexity
function authStatusErrorFor(data: AuthStatusData): AuthStatusError | null {
  if (data.loadError !== null) {
    return { _tag: 'SessionLoadError', cause: new Error(data.loadError) };
  }
  if (!data.authenticated) {
    return { _tag: 'NotAuthenticated' };
  }
  if (data.session === 'unavailable') {
    return { _tag: 'BackendError', cause: new Error(data.reason ?? 'session unavailable') };
  }
  return null;
}

// fallow-ignore-next-line unused-export
export const authStatusEffect = (): Effect.Effect<
  void,
  AuthStatusError,
  BackendService | AuthSessionService
> =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const authSession = yield* AuthSessionService;
    const data = yield* Effect.promise(() =>
      collectAuthStatusData(authStatusDepsFromServices(backend, authSession))
    );
    printAuthStatus(data);
    const error = authStatusErrorFor(data);
    if (error !== null) return yield* Effect.fail<AuthStatusError>(error);
  });

// ─── Entry Point (public API — unchanged signature) ──────────────────────

/**
 * Display auth status with backend validation.
 * Keeps the existing text output and exit behaviour.
 */
export async function authStatus(deps?: AuthStatusDeps): Promise<void> {
  const d = deps ?? (await createDefaultAuthStatusDeps());
  const data = await collectAuthStatusData(d);
  printAuthStatus(data);
  if (data.loadError !== null) {
    console.error(`❌ Could not load auth data: ${data.loadError}`);
    process.exit(1);
  }
}
