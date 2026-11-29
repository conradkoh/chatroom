#!/usr/bin/env bun
/**
 * Start Convex dev using the backend version recorded for the local deployment.
 *
 * Pinning the version avoids prompting for a local backend upgrade on every startup. The
 * deployment's recorded version is authoritative: when `.env.local` pins a different version the
 * pin is rewritten to match, so an upgrade performed outside the wrapper is never undone and an
 * older backend never runs against data the newer one already upgraded.
 *
 * Flow: refuse production or a deploy key → `convex dev --once` pushes the code → watcher starts →
 * pending migrations run in the background against the same deployment.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { applyConvexDevEnvDefaults, buildConvexDevEnv } from './convex-dev-env';
import {
  backendEnvPath,
  deployKeySource,
  describeConvexTarget,
  localBackendConfigPath,
  readBackendEnvFile,
  readEnvValue,
  resolveDevTarget,
  setEnvValue,
} from './convex-target';
import { devMigrationSkipReason, devStartRefusal, runDevMigrationsSafely } from './dev-migrations';

const repoRoot = resolve(dirname(import.meta.path), '..');
const backendDir = resolve(repoRoot, 'services/backend');
const backendVersionEnvName = 'CONVEX_LOCAL_BACKEND_VERSION';

type LocalConfig = {
  backendVersion?: unknown;
};

export function buildConvexDevArgs(
  isLocal: boolean,
  backendVersion: string | undefined,
  extraArgs: string[] = []
): string[] {
  const args = ['pnpm', 'exec', 'convex', 'dev'];
  if (isLocal && backendVersion) {
    args.push('--local-backend-version', backendVersion);
  }
  return [...args, ...extraArgs];
}

/**
 * The local backend version to start, resolved from the deployment's recorded version and the
 * `.env.local` pin. `envFile` is the text `.env.local` must hold afterwards, if it differs.
 */
export type BackendVersionResolution =
  /** config.json names the version; `envFile` is the pin corrected to match. */
  | { kind: 'recorded'; version: string; envFile: string; previousPin?: string }
  /** No config.json yet: the existing pin is the only source of truth. */
  | { kind: 'pinned'; version: string }
  /** No usable version from config.json and no pin. */
  | { kind: 'unresolved' }
  /** config.json exists but is not JSON, so the pin cannot be trusted either. */
  | { kind: 'unreadable' };

/**
 * Decide the local backend version for `convex dev`.
 *
 * The deployment's recorded version always wins when config.json is readable: a pin naming a
 * different (therefore possibly older) version would make the CLI downgrade the backend in place,
 * and data written by the newer backend cannot be read by the older one. The pin is a fallback
 * only when config.json does not exist yet.
 */
export function resolveBackendVersion(input: {
  /** Raw text of services/backend/.env.local. */
  envFile: string;
  /** Raw text of services/backend/.convex/local/default/config.json, or undefined when absent. */
  configText: string | undefined;
}): BackendVersionResolution {
  const pin = readEnvValue(input.envFile, backendVersionEnvName);

  if (input.configText === undefined) {
    return pin ? { kind: 'pinned', version: pin } : { kind: 'unresolved' };
  }

  let config: LocalConfig | null;
  try {
    config = JSON.parse(input.configText) as LocalConfig | null;
  } catch {
    return { kind: 'unreadable' };
  }

  const recorded = config?.backendVersion;
  if (typeof recorded !== 'string' || recorded.length === 0) {
    return pin ? { kind: 'pinned', version: pin } : { kind: 'unresolved' };
  }

  if (pin === recorded) return { kind: 'recorded', version: recorded, envFile: input.envFile };

  return {
    kind: 'recorded',
    version: recorded,
    envFile: setEnvValue(input.envFile, backendVersionEnvName, recorded),
    previousPin: pin,
  };
}

async function readBackendVersion(): Promise<string> {
  const env = await readBackendEnvFile();

  let configText: string | undefined;
  let readError: unknown;
  try {
    configText = await readFile(localBackendConfigPath, 'utf8');
  } catch (error) {
    readError = error;
  }

  const resolution = resolveBackendVersion({ envFile: env, configText });

  switch (resolution.kind) {
    case 'pinned':
      return resolution.version;
    case 'unresolved':
      throw new Error(
        configText === undefined
          ? `Could not read local Convex config at ${localBackendConfigPath}. Run Convex setup first.`
          : `No backendVersion is configured in ${localBackendConfigPath}.`,
        { cause: readError }
      );
    case 'unreadable':
      throw new Error(
        `Could not read local Convex config at ${localBackendConfigPath}: it is not valid JSON. Delete it and run Convex setup again.`
      );
    case 'recorded':
      if (resolution.envFile !== env) {
        await writeFile(backendEnvPath, resolution.envFile, 'utf8');
        console.log(
          resolution.previousPin === undefined
            ? `Saved ${backendVersionEnvName} to ${backendEnvPath}`
            : `Updated ${backendVersionEnvName} in ${backendEnvPath} from ${resolution.previousPin} to ${resolution.version} (the local deployment's recorded version)`
        );
      }
      return resolution.version;
  }
}

/** Options for a `convex dev` child. A local deployment never receives TZ (see buildConvexDevEnv). */
export function convexDevSpawnOptions(
  isLocalDeployment: boolean,
  baseEnv: Readonly<Record<string, string | undefined>>
) {
  return {
    cwd: backendDir,
    env: buildConvexDevEnv(baseEnv, isLocalDeployment),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  } as const;
}

function spawnConvexDev(args: string[], isLocalDeployment: boolean) {
  return Bun.spawn(args, convexDevSpawnOptions(isLocalDeployment, process.env));
}

async function main(): Promise<void> {
  applyConvexDevEnvDefaults();
  const env = process.env;
  const envFile = await readBackendEnvFile();
  const target = resolveDevTarget({ env, envFile });

  const refusal = devStartRefusal(target, deployKeySource({ env, envFile }));
  if (refusal) {
    console.error(`❌ ${refusal}`);
    process.exit(1);
  }

  const isLocalDeployment = target.kind === 'local';
  const backendVersion = isLocalDeployment ? await readBackendVersion() : undefined;
  const extraArgs = process.argv.slice(2);
  const watchArgs = buildConvexDevArgs(isLocalDeployment, backendVersion, extraArgs);

  console.log(
    `Starting Convex dev for ${describeConvexTarget(target)}${backendVersion ? ` with local backend version ${backendVersion}` : ''}`
  );

  const skipReason = devMigrationSkipReason(target, env);
  if (skipReason) {
    console.log(`⏭️  Skipping dev migrations: ${skipReason}.`);
    process.exit(await spawnConvexDev(watchArgs, isLocalDeployment).exited);
  }

  // `convex dev --once` pushes the code and exits. A local backend stops with it, so the
  // watcher below starts it again. Migrations wait for it to answer `convex run`.
  const pushArgs = buildConvexDevArgs(isLocalDeployment, backendVersion, [...extraArgs, '--once']);
  const pushExitCode = await spawnConvexDev(pushArgs, isLocalDeployment).exited;
  if (pushExitCode === 0) {
    void runDevMigrationsSafely(target);
  } else {
    console.warn(
      `⚠️  Skipping dev migrations: the initial push (convex dev --once) exited with ${pushExitCode}. Fix the error, then run \`pnpm migrate\`. The watcher is starting anyway.`
    );
  }

  process.exit(await spawnConvexDev(watchArgs, isLocalDeployment).exited);
}

if (import.meta.main) {
  await main();
}
