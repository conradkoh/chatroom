#!/usr/bin/env bun
/**
 * Convex codegen entry for `pnpm codegen` and the pre-commit hook, plus the `--host`
 * entry that the turbo `codegen` task runs.
 *
 * Dispatch order:
 * 1. Docker daemon reachable: run the compose `codegen` recipe from the repository root,
 *    then tear down the Compose resources.
 * 2. Docker unreachable and a Convex deployment selection exists: run the turbo host path.
 * 3. Neither available: print one warning line and exit 0 so the commit continues.
 *
 * Inside the container Docker is unavailable and the entrypoint exports the self-hosted
 * selection, so the container takes the host path and never starts a second container.
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';

import { applyConvexDevEnvDefaults, buildConvexDevEnv } from './convex-dev-env';

const repoRoot = resolve(dirname(import.meta.path), '..');
const backendDir = resolve(repoRoot, 'services/backend');

/** Existing host codegen command, run in services/backend. */
const HOST_CODEGEN_COMMAND = [
  'pnpm',
  'exec',
  'convex',
  'codegen',
  '--typecheck',
  'disable',
] as const;

/** Existing container recipe, run from the repository root. */
export const CONTAINER_CODEGEN_COMMAND = [
  'docker',
  'compose',
  'run',
  '--rm',
  '--build',
  'codegen',
] as const;

/** Compose teardown, run from the repository root after container codegen. */
export const CONTAINER_TEARDOWN_COMMAND = [
  'docker',
  'compose',
  'down',
  '--volumes',
  '--remove-orphans',
  '--rmi',
  'local',
] as const;

/** Existing turbo path that runs the backend host codegen task. */
export const TURBO_HOST_CODEGEN_COMMAND = [
  'pnpm',
  'turbo',
  'run',
  'codegen',
  '--filter=@workspace/backend',
  '--output-logs=errors-only',
] as const;

export type CodegenMode = 'container' | 'host' | 'skip';

type CodegenEnv = Readonly<Record<string, string | undefined>>;

/** True when the Convex CLI has a deployment selection from the process environment. */
function hasDeploymentSelection(env: CodegenEnv): boolean {
  if (env.CONVEX_DEPLOYMENT) return true;
  if (env.CONVEX_DEPLOY_KEY) return true;
  return Boolean(env.CONVEX_SELF_HOSTED_URL && env.CONVEX_SELF_HOSTED_ADMIN_KEY);
}

/** Decide how codegen runs: Docker first, then a configured host, otherwise skip. */
export function resolveCodegenMode(input: {
  dockerAvailable: boolean;
  env: CodegenEnv;
}): CodegenMode {
  if (input.dockerAvailable) return 'container';
  return hasDeploymentSelection(input.env) ? 'host' : 'skip';
}

/** Single warning line printed when neither Docker nor a deployment selection is available. */
const SKIPPED_WARNING =
  '⚠️  Convex codegen skipped: Docker is unreachable and no Convex deployment is selected. The commit continues; start Docker or set a deployment, then run pnpm codegen.';

/** Single warning line printed when the Compose teardown fails. */
function teardownFailureWarning(exitCode: number): string {
  return `⚠️  Convex codegen cleanup failed with exit code ${exitCode}. Run ${CONTAINER_TEARDOWN_COMMAND.join(' ')} to remove leftover Compose resources.`;
}

/** Selected entry path from the command line. */
export type CodegenEntry = 'host' | 'dispatch';

/** `--host` runs host codegen directly; without it the command dispatches on Docker and env. */
export function resolveCodegenEntry(argv: readonly string[]): CodegenEntry {
  return argv.includes('--host') ? 'host' : 'dispatch';
}

/** True when `docker info` succeeds (CLI present and daemon reachable). */
function isDockerAvailable(): boolean {
  const result = spawnSync('docker', ['info'], { stdio: 'ignore' });
  return result.status === 0;
}

/** External effects of the dispatch; tests inject fakes. */
export type CodegenDeps = {
  env: CodegenEnv;
  probeDocker: () => boolean;
  spawnContainer: () => Promise<number>;
  teardownContainer: () => Promise<number>;
  spawnHost: () => Promise<number>;
  warn: (message: string) => void;
};

/** Run codegen for the current environment and return the exit code. */
export async function runCodegen(deps: CodegenDeps): Promise<number> {
  const mode = resolveCodegenMode({ dockerAvailable: deps.probeDocker(), env: deps.env });
  if (mode === 'container') {
    const codegenStatus = await deps.spawnContainer();
    const teardownStatus = await deps.teardownContainer();
    if (teardownStatus !== 0) deps.warn(teardownFailureWarning(teardownStatus));
    return codegenStatus;
  }
  if (mode === 'host') return deps.spawnHost();
  deps.warn(SKIPPED_WARNING);
  return 0;
}

/** Capture a command's output and print it only when the command fails. */
async function spawnQuietOnSuccess(args: readonly string[], cwd: string): Promise<number> {
  const child = Bun.spawn([...args], {
    cwd,
    stdin: 'inherit',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  }
  return exitCode;
}

/** Existing host codegen path: `convex codegen` in services/backend (`--host`). */
async function runHostCodegen(): Promise<number> {
  applyConvexDevEnvDefaults();
  const child = Bun.spawn([...HOST_CODEGEN_COMMAND], {
    cwd: backendDir,
    // `convex codegen` may start an ephemeral local backend, which panics on a non-UTC TZ.
    // This entry does not classify the deployment, so TZ is always removed here.
    env: buildConvexDevEnv(process.env, true),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return child.exited;
}

function defaultDeps(): CodegenDeps {
  return {
    env: process.env,
    probeDocker: isDockerAvailable,
    spawnContainer: () => spawnQuietOnSuccess(CONTAINER_CODEGEN_COMMAND, repoRoot),
    teardownContainer: () => spawnQuietOnSuccess(CONTAINER_TEARDOWN_COMMAND, repoRoot),
    spawnHost: () => spawnQuietOnSuccess(TURBO_HOST_CODEGEN_COMMAND, repoRoot),
    warn: (message) => console.warn(message),
  };
}

async function main(): Promise<number> {
  if (resolveCodegenEntry(process.argv) === 'host') return runHostCodegen();
  return runCodegen(defaultDeps());
}

if (import.meta.main) {
  process.exit(await main());
}
