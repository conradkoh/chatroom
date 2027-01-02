/**
 * Update command
 * Updates the chatroom CLI to the latest version.
 *
 * `runCliUpdate` returns the reusable outcome that `machine daemon update`
 * calls; `update` keeps the `chatroom update` text output and exit behaviour.
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { Effect, type Layer } from 'effect';

import type { UpdateDeps } from './deps.js';
import { UpdateService, UpdateServiceLive } from './update-service.js';
import { getVersion } from '../../version.js';

const execAsync = promisify(exec);

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { UpdateDeps } from './deps.js';

// ─── Domain errors ─────────────────────────────────────────────────────────

export type UpdateError =
  | { readonly _tag: 'NpmNotAvailable' }
  | { readonly _tag: 'VersionCheckFailed' }
  | { readonly _tag: 'UpdateFailed'; readonly cause: Error };

export type CliUpdateResult =
  | {
      readonly ok: true;
      readonly status: 'updated' | 'up_to_date';
      readonly fromVersion: string;
      readonly toVersion: string;
    }
  | {
      readonly ok: false;
      readonly code: 'npm_not_available' | 'version_check_failed' | 'update_failed';
      readonly message: string;
    };

type UpdateOutcome = {
  status: 'updated' | 'up_to_date';
  fromVersion: string;
  toVersion: string;
};

// ─── Default Deps Factory ──────────────────────────────────────────────────

function createDefaultDeps(): UpdateDeps {
  return {
    getVersion,
    exec: (cmd: string) =>
      execAsync(cmd).then((r) => ({ stdout: r.stdout ?? '', stderr: r.stderr })),
  };
}

/**
 * Build Effect Layer from UpdateDeps (for backward-compat with tests)
 */
function layerFromDeps(deps: UpdateDeps): Layer.Layer<UpdateService> {
  return UpdateServiceLive({
    getVersion: deps.getVersion,
    exec: deps.exec,
  });
}

// ─── Effect Programs ───────────────────────────────────────────────────────

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * All errors are typed; caller decides how to handle them.
 */
const runUpdateProgram = (
  log: (line: string) => void
): Effect.Effect<UpdateOutcome, UpdateError, UpdateService> =>
  Effect.gen(function* () {
    const updateService = yield* UpdateService;

    log('\n🔄 Checking for updates...\n');

    // Check if npm is available
    const npmCheckResult = yield* updateService.exec('npm --version').pipe(
      Effect.catch(() =>
        Effect.fail<UpdateError>({
          _tag: 'NpmNotAvailable',
        })
      )
    );

    if (!npmCheckResult) {
      return yield* Effect.fail<UpdateError>({ _tag: 'NpmNotAvailable' });
    }

    const currentVersion = yield* updateService.getVersion();
    log(`   Current version: ${currentVersion}`);

    // Check latest version
    const latestVersionResult = yield* updateService.exec('npm view chatroom-cli version').pipe(
      Effect.catch(() =>
        Effect.fail<UpdateError>({
          _tag: 'VersionCheckFailed',
        })
      )
    );

    const latestVersion = latestVersionResult.stdout.trim() || null;

    if (!latestVersion) {
      return yield* Effect.fail<UpdateError>({ _tag: 'VersionCheckFailed' });
    }

    log(`   Latest version:  ${latestVersion}`);

    if (currentVersion === latestVersion) {
      log('\n✅ You already have the latest version!');
      return {
        status: 'up_to_date' as const,
        fromVersion: currentVersion,
        toVersion: latestVersion,
      };
    }

    log('\n📦 Updating to latest version...\n');

    // Install latest version
    const installResult = yield* updateService.exec('npm install -g chatroom-cli@latest').pipe(
      Effect.mapError((cause): UpdateError => ({
        _tag: 'UpdateFailed',
        cause,
      }))
    );

    if (installResult.stdout) {
      log(installResult.stdout);
    }

    log('\n✅ Successfully updated chatroom-cli!');
    log(`   ${currentVersion} → ${latestVersion}`);
    return {
      status: 'updated' as const,
      fromVersion: currentVersion,
      toVersion: latestVersion,
    };
  });

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * Kept for the Effect pipeline tests.
 */
// fallow-ignore-next-line unused-export
export const updateEffect = (): Effect.Effect<void, UpdateError, UpdateService> =>
  Effect.gen(function* () {
    yield* runUpdateProgram((line) => console.log(line));
  });

// ─── Reusable outcome ──────────────────────────────────────────────────────

function failureResult(error: UpdateError): CliUpdateResult {
  switch (error._tag) {
    case 'NpmNotAvailable':
      return { ok: false, code: 'npm_not_available', message: 'npm is not available' };
    case 'VersionCheckFailed':
      return {
        ok: false,
        code: 'version_check_failed',
        message: 'Could not check the latest version',
      };
    case 'UpdateFailed':
      return { ok: false, code: 'update_failed', message: error.cause.message };
  }
}

/**
 * Run the existing update steps and return a structured outcome.
 *
 * Progress lines print only when a logger is passed. `machine daemon update`
 * calls this with no logger so its stdout stays valid JSON.
 */
export async function runCliUpdate(
  deps?: UpdateDeps,
  log?: (line: string) => void
): Promise<CliUpdateResult> {
  const d = deps ?? createDefaultDeps();
  const layer = layerFromDeps(d);
  const outcome = await Effect.runPromise(
    runUpdateProgram(log ?? (() => undefined)).pipe(
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (error: UpdateError) => ({ ok: false as const, error }),
      }),
      Effect.provide(layer)
    )
  );

  if (!outcome.ok) {
    return failureResult(outcome.error);
  }
  return {
    ok: true,
    status: outcome.value.status,
    fromVersion: outcome.value.fromVersion,
    toVersion: outcome.value.toVersion,
  };
}

// ─── Entry Point (public API — unchanged signature) ────────────────────────

/**
 * Update the CLI to the latest version.
 * Keeps the existing text output and exit behaviour.
 */
export async function update(deps?: UpdateDeps): Promise<void> {
  const result = await runCliUpdate(deps, (line) => console.log(line));
  if (result.ok) return;

  if (result.code === 'npm_not_available') {
    console.error('❌ npm is not available. Please install npm to update.');
    process.exit(1);
  } else if (result.code === 'version_check_failed') {
    console.error('❌ Could not check for latest version.');
    console.error('   You can manually update with: npm install -g chatroom-cli@latest');
    process.exit(1);
  } else {
    console.error(`\n❌ Update failed: ${result.message}`);
    console.error('\n   Try running manually with sudo:');
    console.error('   sudo npm install -g chatroom-cli@latest');
    process.exit(1);
  }
}
