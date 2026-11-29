#!/usr/bin/env bun
/**
 * Start Convex dev using the backend version recorded for the local deployment.
 *
 * Pinning the version avoids prompting for a local backend upgrade on every startup. The
 * deployment's recorded version is authoritative: when `.env.local` pins a different version the
 * pin is rewritten to match, so an upgrade performed outside the wrapper is never undone and an
 * older backend never runs against data the newer one already upgraded. Every path that cannot
 * establish the recorded version aborts instead of falling back to the pin.
 *
 * Flow: refuse production or a deploy key → `convex dev --once` pushes the code → watcher starts →
 * pending migrations run in the background against the same deployment.
 */

import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { applyConvexDevEnvDefaults, buildConvexDevEnv } from './convex-dev-env';
import {
  backendEnvPath,
  type ConvexTarget,
  deployKeySource,
  describeConvexTarget,
  localBackendConfigPath,
  readBackendEnvFile,
  readEnvValue,
  readLocalBackendConfig,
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
  /** No config.json yet and no pin. */
  | { kind: 'unresolved' }
  /** config.json exists but cannot be trusted, so the pin cannot be trusted either. */
  | { kind: 'unreadable'; reason: 'invalid-json' | 'missing-backend-version'; cause?: unknown };

/**
 * Decide the local backend version for `convex dev`.
 *
 * The deployment's recorded version always wins when config.json is readable: a pin naming a
 * different (therefore possibly older) version would make the CLI downgrade the backend in place,
 * and data written by the newer backend cannot be read by the older one. The pin is a fallback
 * only when config.json does not exist yet. A config.json that exists but is unusable fails
 * closed, because nothing proves the pin still matches the deployment.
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
  } catch (cause) {
    return { kind: 'unreadable', reason: 'invalid-json', cause };
  }

  const recorded = config?.backendVersion;
  if (typeof recorded !== 'string' || recorded.length === 0) {
    return { kind: 'unreadable', reason: 'missing-backend-version' };
  }

  // Always canonicalise: this rewrites a stale pin, and also collapses a duplicate pin whose first
  // occurrence already matches (`readEnvValue` keeps the first, dotenv the last).
  const canonicalEnvFile = setEnvValue(input.envFile, backendVersionEnvName, recorded);
  if (canonicalEnvFile === input.envFile) {
    return { kind: 'recorded', version: recorded, envFile: input.envFile };
  }
  return pin === undefined || pin === recorded
    ? { kind: 'recorded', version: recorded, envFile: canonicalEnvFile }
    : { kind: 'recorded', version: recorded, envFile: canonicalEnvFile, previousPin: pin };
}

/**
 * Replace `filePath` atomically: write a sibling temp file, then rename it over `filePath`. The
 * temp file inherits `filePath`'s permission bits, and is removed if either step fails.
 */
export async function writeFileAtomically(filePath: string, text: string): Promise<void> {
  const { mode } = await stat(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', mode: mode & 0o777 });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

/** Actionable message for a file the wrapper needed but could not read or replace. */
function fileOperationError(action: 'read' | 'update', filePath: string, error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : 'unknown error';
  return `Could not ${action} ${filePath} (${code}). Fix the file's permissions, then run \`pnpm dev\` again.`;
}

/** Why a present config.json cannot be trusted, naming a command that recovers. */
function unreadableConfigError(
  resolution: Extract<BackendVersionResolution, { kind: 'unreadable' }>
): Error {
  if (resolution.reason === 'invalid-json') {
    const message = `Could not read local Convex config at ${localBackendConfigPath}: it is not valid JSON. Delete it and run \`pnpm setup\` again (or \`npx convex dev\` in services/backend) to recreate the local deployment.`;
    return resolution.cause === undefined
      ? new Error(message)
      : new Error(message, { cause: resolution.cause });
  }
  return new Error(
    `No backendVersion is recorded in ${localBackendConfigPath}. Run \`pnpm setup\` (or \`npx convex dev\` in services/backend) once to record the local backend version, then run \`pnpm dev\` again.`
  );
}

/** Inputs for `readBackendVersion`. Production passes the real files; specs pass temporary ones. */
export type BackendVersionDeps = {
  /** Text of services/backend/.env.local, already read successfully. */
  envFile: string;
  /** config.json text, or undefined when the file does not exist. Throws for any other read error. */
  readConfigText: () => Promise<string | undefined>;
  /** Replace the text of services/backend/.env.local atomically. */
  writeEnvFile: (text: string) => Promise<void>;
  /** Progress line for the user. */
  log: (message: string) => void;
};

/**
 * Resolve the local backend version and persist the pin. Throws, before anything starts, when the
 * recorded version cannot be established or the pin cannot be written.
 */
export async function readBackendVersion(deps: BackendVersionDeps): Promise<string> {
  let configText: string | undefined;
  try {
    configText = await deps.readConfigText();
  } catch (error) {
    throw new Error(fileOperationError('read', localBackendConfigPath, error), { cause: error });
  }

  const resolution = resolveBackendVersion({ envFile: deps.envFile, configText });

  switch (resolution.kind) {
    case 'pinned':
      return resolution.version;
    case 'unresolved':
      throw new Error(
        `No local Convex backend version is known: ${localBackendConfigPath} does not exist and ${backendEnvPath} has no ${backendVersionEnvName}. Run Convex setup first (\`pnpm setup\`, or \`npx convex dev\` once in services/backend).`
      );
    case 'unreadable':
      throw unreadableConfigError(resolution);
    case 'recorded': {
      if (resolution.envFile !== deps.envFile) {
        try {
          await deps.writeEnvFile(resolution.envFile);
        } catch (error) {
          throw new Error(fileOperationError('update', backendEnvPath, error), { cause: error });
        }
        deps.log(
          resolution.previousPin === undefined
            ? `Saved ${backendVersionEnvName} to ${backendEnvPath}`
            : `Updated ${backendVersionEnvName} in ${backendEnvPath} from ${resolution.previousPin} to ${resolution.version} (the local deployment's recorded version)`
        );
      }
      return resolution.version;
    }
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

/** Every external effect `startConvexDev` needs. Production uses real files and processes. */
export type StartConvexDevDeps = {
  /** Process environment. Takes precedence over `.env.local`, as the Convex CLI does. */
  env: Record<string, string | undefined>;
  /** CLI arguments after the script name, forwarded to `convex dev`. */
  extraArgs: string[];
  /** Raw text of services/backend/.env.local. Throws for a file that exists but cannot be read. */
  readEnvFile: () => Promise<string>;
  /** config.json text, or undefined when absent. Throws for any other read error. */
  readConfigText: () => Promise<string | undefined>;
  /** Replace the text of services/backend/.env.local atomically. */
  writeEnvFile: (text: string) => Promise<void>;
  /** Start one `convex dev` child and expose its exit code. */
  spawn: (args: string[], isLocalDeployment: boolean) => { exited: Promise<number> };
  /** Fire-and-forget dev migrations for the started deployment. */
  runMigrations: (target: ConvexTarget) => void;
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
};

/**
 * Run the dev flow for the resolved target and return the watcher's exit code. Throws — before
 * any `convex dev` child starts — when the local backend version cannot be established.
 */
export async function startConvexDev(deps: StartConvexDevDeps): Promise<number> {
  let envFile: string;
  try {
    envFile = await deps.readEnvFile();
  } catch (error) {
    throw new Error(fileOperationError('read', backendEnvPath, error), { cause: error });
  }
  const target = resolveDevTarget({ env: deps.env, envFile });

  const refusal = devStartRefusal(target, deployKeySource({ env: deps.env, envFile }));
  if (refusal) {
    deps.error(`❌ ${refusal}`);
    return 1;
  }

  const isLocalDeployment = target.kind === 'local';
  const backendVersion = isLocalDeployment
    ? await readBackendVersion({
        envFile,
        readConfigText: deps.readConfigText,
        writeEnvFile: deps.writeEnvFile,
        log: deps.log,
      })
    : undefined;
  const watchArgs = buildConvexDevArgs(isLocalDeployment, backendVersion, deps.extraArgs);

  deps.log(
    `Starting Convex dev for ${describeConvexTarget(target)}${backendVersion ? ` with local backend version ${backendVersion}` : ''}`
  );

  const skipReason = devMigrationSkipReason(target, deps.env);
  if (skipReason) {
    deps.log(`⏭️  Skipping dev migrations: ${skipReason}.`);
    return deps.spawn(watchArgs, isLocalDeployment).exited;
  }

  // `convex dev --once` pushes the code and exits. A local backend stops with it, so the
  // watcher below starts it again. Migrations wait for it to answer `convex run`.
  const pushArgs = buildConvexDevArgs(isLocalDeployment, backendVersion, [
    ...deps.extraArgs,
    '--once',
  ]);
  const pushExitCode = await deps.spawn(pushArgs, isLocalDeployment).exited;
  if (pushExitCode === 0) {
    deps.runMigrations(target);
  } else {
    deps.warn(
      `⚠️  Skipping dev migrations: the initial push (convex dev --once) exited with ${pushExitCode}. Fix the error, then run \`pnpm migrate\`. The watcher is starting anyway.`
    );
  }

  return deps.spawn(watchArgs, isLocalDeployment).exited;
}

/** Production wiring for `startConvexDev`: the real files, processes, and console. */
function defaultDeps(): StartConvexDevDeps {
  return {
    env: process.env,
    extraArgs: process.argv.slice(2),
    readEnvFile: readBackendEnvFile,
    readConfigText: readLocalBackendConfig,
    writeEnvFile: (text) => writeFileAtomically(backendEnvPath, text),
    spawn: spawnConvexDev,
    runMigrations: (target) => void runDevMigrationsSafely(target),
    log: (message) => console.log(message),
    warn: (message) => console.warn(message),
    error: (message) => console.error(message),
  };
}

async function main(): Promise<number> {
  applyConvexDevEnvDefaults();
  try {
    return await startConvexDev(defaultDeps());
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause instanceof Error) console.error(`   Cause: ${cause.message}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await main());
}
