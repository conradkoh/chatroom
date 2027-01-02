#!/usr/bin/env bun
/**
 * Convex codegen entry for `pnpm codegen`, the pre-commit hook, and CI, plus the `--host`
 * entry that the turbo `codegen` task runs.
 *
 * Dispatch order:
 * 1. Docker daemon reachable: build the codegen image in the fixed Compose project
 *    `convex-codegen-build`, run the compose `codegen` recipe from the repository root in a
 *    per-run Compose project, then tear down that per-run project.
 * 2. Docker unreachable and a Convex deployment selection exists: run the turbo host path.
 * 3. Neither available: print one warning line and exit 0 so the commit continues.
 *
 * The `--staged` entry is the pre-commit gate. It skips when no staged file changes a
 * codegen input. The `--strict` entry is the CI gate; it fails when codegen cannot run.
 * Inside the container Docker is unavailable and the entrypoint exports the self-hosted
 * selection, so the container takes the host path and starts no second container.
 */
import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';

import { applyConvexDevEnvDefaults, buildConvexDevEnv } from './convex-dev-env';

const repoRoot = resolve(dirname(import.meta.path), '..');
const backendDir = resolve(repoRoot, 'services/backend');

export type CodegenEnv = Readonly<Record<string, string | undefined>>;
export type CodegenMode = 'container' | 'host' | 'skip';

export type CommandOutcome = { exitCode: number; timedOut: boolean };
export type StepBudget = { timeoutMs: number; killGraceMs: number };
export type ProjectBudget = StepBudget & { projectName: string };
type HostBudget = { timeoutMs: number | undefined; killGraceMs: number };

export type CodegenTimeouts = {
  probeMs: number;
  containerMs: number;
  teardownMs: number;
  hostMs: number;
  killGraceMs: number;
};

/** Budgets for the pre-commit hook: one warning and exit 0 on timeout so the commit continues. */
export const HOOK_TIMEOUTS: CodegenTimeouts = {
  probeMs: 10_000,
  containerMs: 80_000,
  teardownMs: 15_000,
  hostMs: 60_000,
  killGraceMs: 3_000,
};

/** Budgets for an explicit run or a CI run: a timeout exits 124. */
export const EXPLICIT_TIMEOUTS: CodegenTimeouts = {
  probeMs: 10_000,
  containerMs: 300_000,
  teardownMs: 15_000,
  hostMs: 180_000,
  killGraceMs: 3_000,
};

export const TIMEOUT_EXIT_CODE = 124;

/** Staged paths that can change generated bindings. Mirrors the turbo `codegen` inputs. */
export const CODEGEN_INPUT_PATHSPECS = [
  'services/backend/convex',
  ':(exclude)services/backend/convex/_generated',
  'services/backend/package.json',
  'pnpm-lock.yaml',
] as const;

/** Existing host codegen command, run in services/backend. */
export const HOST_CODEGEN_COMMAND = [
  'pnpm',
  'exec',
  'convex',
  'codegen',
  '--typecheck',
  'disable',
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

/**
 * Spawn options for the direct `convex codegen` host entry.
 *
 * `convex codegen` may start an ephemeral local backend, which panics on a non-UTC TZ.
 * This entry does not classify the deployment, so TZ is always removed here.
 */
export function convexHostCodegenSpawnOptions(
  baseEnv: Readonly<Record<string, string | undefined>>
) {
  return {
    args: HOST_CODEGEN_COMMAND,
    cwd: backendDir,
    env: buildConvexDevEnv(baseEnv, true),
  } as const;
}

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

export type CodegenEntry = 'host' | 'staged' | 'strict' | 'dispatch';

/** Select the entry path from the command line. `--host` wins over `--staged`; `--staged` wins over `--strict`. */
export function resolveCodegenEntry(argv: readonly string[]): CodegenEntry {
  if (argv.includes('--host')) return 'host';
  if (argv.includes('--staged')) return 'staged';
  if (argv.includes('--strict')) return 'strict';
  return 'dispatch';
}

/** Fixed Compose project used only for `docker compose build`. Keeps the image config label stable. */
export const CODEGEN_BUILD_PROJECT = 'convex-codegen-build';

/** Build the codegen image into the per-checkout tag with one fixed Compose project. */
export function containerBuildCommand(): string[] {
  return ['docker', 'compose', '-p', CODEGEN_BUILD_PROJECT, 'build', 'codegen'];
}

/** Run codegen in one per-run Compose project using the image the build step produced. */
export function containerRunCommand(projectName: string): string[] {
  return ['docker', 'compose', '-p', projectName, 'run', '--rm', 'codegen'];
}

/** Docker label filter that selects the containers of one Compose project. */
export function projectLabelFilter(projectName: string): string {
  return `label=com.docker.compose.project=${projectName}`;
}

/**
 * Teardown commands for one Compose project: list its containers by project label, force-remove
 * them (including a one-off `run` container), then remove the project network and volume.
 * The cached codegen image stays.
 */
export function teardownProjectCommands(projectName: string): {
  listContainers: string[];
  removeContainers: (ids: readonly string[]) => string[];
  down: string[];
} {
  return {
    listContainers: ['docker', 'ps', '-aq', '--filter', projectLabelFilter(projectName)],
    removeContainers: (ids) => ['docker', 'rm', '--force', ...ids],
    down: ['docker', 'compose', '-p', projectName, 'down', '--volumes', '--remove-orphans'],
  };
}

/** Stable per-checkout image tag: one checkout keeps its cache and never retags another checkout. */
export function codegenImageTag(repoRootPath: string): string {
  const key = createHash('sha256').update(repoRootPath).digest('hex').slice(0, 12);
  return `next-convex-codegen:${key}`;
}

/** No second timeout inside the container; otherwise the host timeout budget applies. */
export function resolveHostTimeoutMs(
  env: CodegenEnv,
  timeouts: CodegenTimeouts
): number | undefined {
  return env.CONVEX_CODEGEN_IN_CONTAINER === '1' ? undefined : timeouts.hostMs;
}

/** External effects of the dispatch; tests inject fakes through this port. */
export type CodegenDeps = {
  env: CodegenEnv;
  readStagedCodegenInputs: () => Promise<string[] | null>;
  createProjectName: () => string;
  probeDocker: (budget: StepBudget) => Promise<boolean>;
  spawnContainer: (budget: ProjectBudget) => Promise<CommandOutcome>;
  teardownContainer: (budget: ProjectBudget) => Promise<CommandOutcome>;
  spawnTurboHost: (budget: HostBudget) => Promise<CommandOutcome>;
  spawnConvexHost: (budget: HostBudget) => Promise<CommandOutcome>;
  warn: (message: string) => void;
};

export type RunCodegenOptions = {
  timeouts: CodegenTimeouts;
  onTimeout: 'skip' | 'fail';
  /** What the skip branch returns. Explicit runs skip with 0; `--strict` returns 1. */
  onSkip?: 'skip' | 'fail';
};

/** Single warning line printed when neither Docker nor a deployment selection is available. */
const SKIPPED_WARNING =
  '⚠️  Convex codegen skipped: Docker is unreachable and no Convex deployment is selected. The commit continues; start Docker or set a deployment, then run pnpm codegen.';

/** Single warning line printed when the opt-out skips staged codegen inputs. */
const SKIP_BY_ENV_WARNING =
  '⚠️  Convex codegen skipped: CONVEX_CODEGEN_SKIP is set and staged codegen inputs changed. The commit continues; run pnpm codegen before you push.';

/** Single warning line printed when the container run times out. */
function containerTimeoutWarning(ms: number): string {
  return `⚠️  Convex codegen timed out after ${Math.round(ms / 1000)}s in the container and was stopped. Run pnpm codegen before you push.`;
}

/** Single warning line printed when the host path times out. */
function hostTimeoutWarning(ms: number): string {
  return `⚠️  Convex codegen timed out after ${Math.round(ms / 1000)}s on the host and was stopped. Run pnpm codegen before you push.`;
}

/** Single warning line printed when the Compose teardown fails. */
function teardownFailureWarning(projectName: string, outcome: CommandOutcome): string {
  return `⚠️  Convex codegen cleanup failed with exit code ${outcome.exitCode}. Run docker rm --force $(docker ps -aq --filter label=com.docker.compose.project=${projectName}) and docker compose -p ${projectName} down --volumes --remove-orphans to remove leftover Compose resources.`;
}

function timeoutExitCode(onTimeout: RunCodegenOptions['onTimeout']): number {
  return onTimeout === 'skip' ? 0 : TIMEOUT_EXIT_CODE;
}

async function runContainerMode(
  deps: CodegenDeps,
  timeouts: CodegenTimeouts,
  onTimeout: RunCodegenOptions['onTimeout']
): Promise<number> {
  const projectName = deps.createProjectName();
  const result = await deps.spawnContainer({
    projectName,
    timeoutMs: timeouts.containerMs,
    killGraceMs: timeouts.killGraceMs,
  });
  const teardown = await deps.teardownContainer({
    projectName,
    timeoutMs: timeouts.teardownMs,
    killGraceMs: timeouts.killGraceMs,
  });
  if (isFailedStep(teardown)) deps.warn(teardownFailureWarning(projectName, teardown));
  if (!result.timedOut) return result.exitCode;
  deps.warn(containerTimeoutWarning(timeouts.containerMs));
  return timeoutExitCode(onTimeout);
}

async function runHostMode(
  deps: CodegenDeps,
  timeouts: CodegenTimeouts,
  onTimeout: RunCodegenOptions['onTimeout']
): Promise<number> {
  const result = await deps.spawnTurboHost({
    timeoutMs: resolveHostTimeoutMs(deps.env, timeouts),
    killGraceMs: timeouts.killGraceMs,
  });
  if (!result.timedOut) return result.exitCode;
  deps.warn(hostTimeoutWarning(timeouts.hostMs));
  return timeoutExitCode(onTimeout);
}

/** Run codegen for the current environment and return the exit code. */
export async function runCodegen(deps: CodegenDeps, options: RunCodegenOptions): Promise<number> {
  const dockerAvailable = await deps.probeDocker({
    timeoutMs: options.timeouts.probeMs,
    killGraceMs: options.timeouts.killGraceMs,
  });
  const mode = resolveCodegenMode({ dockerAvailable, env: deps.env });
  if (mode === 'container') return runContainerMode(deps, options.timeouts, options.onTimeout);
  if (mode === 'host') return runHostMode(deps, options.timeouts, options.onTimeout);
  deps.warn(SKIPPED_WARNING);
  return options.onSkip === 'fail' ? 1 : 0;
}

/**
 * Pre-commit entry: skip when no staged file changes a codegen input, honor
 * `CONVEX_CODEGEN_SKIP=1`, then dispatch with the hook budget and exit 0 on timeout.
 */
export async function runStagedCodegen(
  deps: CodegenDeps,
  timeouts: CodegenTimeouts = HOOK_TIMEOUTS
): Promise<number> {
  const staged = await deps.readStagedCodegenInputs();
  if (staged !== null && staged.length === 0) return 0;
  if (deps.env.CONVEX_CODEGEN_SKIP === '1') {
    deps.warn(SKIP_BY_ENV_WARNING);
    return 0;
  }
  return runCodegen(deps, { timeouts, onTimeout: 'skip' });
}

/** Direct host entry used by `--host`; a timeout fails with exit code 124. */
export async function runHostCodegen(
  deps: CodegenDeps,
  timeouts: CodegenTimeouts = EXPLICIT_TIMEOUTS
): Promise<number> {
  const result = await deps.spawnConvexHost({
    timeoutMs: resolveHostTimeoutMs(deps.env, timeouts),
    killGraceMs: timeouts.killGraceMs,
  });
  if (result.timedOut) {
    deps.warn(hostTimeoutWarning(timeouts.hostMs));
    return TIMEOUT_EXIT_CODE;
  }
  return result.exitCode;
}

export type BoundedCommandInput = {
  args: readonly string[];
  cwd: string;
  timeoutMs?: number;
  killGraceMs: number;
  env?: Record<string, string | undefined>;
  output?: 'capture' | 'ignore';
};

export type BoundedCommandResult = CommandOutcome & { stdout: string; stderr: string };

type SpawnedProcess = {
  pid: number;
  exited: Promise<number>;
  stdout?: ReadableStream<Uint8Array>;
  stderr?: ReadableStream<Uint8Array>;
};

/** Start a command in its own process group. A missing executable yields `null`. */
function spawnDetached(input: BoundedCommandInput, capture: boolean): SpawnedProcess | null {
  const stdio = capture ? 'pipe' : 'ignore';
  try {
    return Bun.spawn([...input.args], {
      cwd: input.cwd,
      env: input.env,
      detached: true,
      stdin: 'inherit',
      stdout: stdio,
      stderr: stdio,
    });
  } catch {
    return null;
  }
}

function streamText(stream: ReadableStream<Uint8Array> | undefined): Promise<string> {
  return stream ? new Response(stream).text() : Promise.resolve('');
}

/** Read both output streams concurrently with the process exit. */
function startOutputCapture(child: SpawnedProcess, capture: boolean): Promise<[string, string]> {
  if (!capture) return Promise.resolve(['', '']);
  return Promise.all([streamText(child.stdout), streamText(child.stderr)]);
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

function normalizeExitCode(code: number | null | undefined): number {
  return code ?? 1;
}

/** Run one external command in its own process group, bound it by a timeout, and capture its output. */
export async function runBoundedCommand(input: BoundedCommandInput): Promise<BoundedCommandResult> {
  const capture = input.output !== 'ignore';
  const child = spawnDetached(input, capture);
  if (!child) return { exitCode: 127, timedOut: false, stdout: '', stderr: '' };

  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const outputPromise = startOutputCapture(child, capture);
  const onTimeout = () => {
    timedOut = true;
    signalProcessGroup(child.pid, 'SIGTERM');
    killTimer = setTimeout(() => signalProcessGroup(child.pid, 'SIGKILL'), input.killGraceMs);
  };
  const termTimer =
    input.timeoutMs === undefined ? undefined : setTimeout(onTimeout, input.timeoutMs);

  try {
    const exitCode = normalizeExitCode(await child.exited);
    const [stdout, stderr] = await outputPromise;
    return { exitCode, timedOut, stdout, stderr };
  } finally {
    clearTimeout(termTimer);
    clearTimeout(killTimer);
  }
}

/** Staged file paths that change codegen inputs. `null` means the git query failed or timed out. */
export async function readStagedCodegenInputs(cwd: string): Promise<string[] | null> {
  const result = await runBoundedCommand({
    args: [
      'git',
      'diff',
      '--cached',
      '--name-only',
      '-z',
      '--no-renames',
      '--',
      ...CODEGEN_INPUT_PATHSPECS,
    ],
    cwd,
    timeoutMs: 5_000,
    killGraceMs: 1_000,
  });
  if (result.timedOut || result.exitCode !== 0) return null;
  return result.stdout.split('\0').filter(Boolean);
}

function isFailedStep(outcome: CommandOutcome): boolean {
  return outcome.timedOut || outcome.exitCode !== 0;
}

/** Print captured output when a step fails or times out, as the quiet-on-success rule requires. */
function printCapturedOutput(result: BoundedCommandResult): void {
  if (!isFailedStep(result)) return;
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
}

/** Run one command and print its output when it fails or times out. */
async function runReportedCommand(input: BoundedCommandInput): Promise<CommandOutcome> {
  const result = await runBoundedCommand(input);
  printCapturedOutput(result);
  return { exitCode: result.exitCode, timedOut: result.timedOut };
}

/** Runs one bounded external command. Tests pass a fake to observe the teardown sequence. */
export type CommandRunner = (input: BoundedCommandInput) => Promise<BoundedCommandResult>;

type TeardownBudget = { deadline: number; killGraceMs: number };

function commandOutcome(result: BoundedCommandResult): CommandOutcome {
  if (result.timedOut) return { exitCode: TIMEOUT_EXIT_CODE, timedOut: true };
  return { exitCode: result.exitCode, timedOut: false };
}

async function runTeardownStep(
  args: readonly string[],
  budget: TeardownBudget,
  run: CommandRunner
): Promise<BoundedCommandResult> {
  if (Date.now() >= budget.deadline) {
    return { exitCode: TIMEOUT_EXIT_CODE, timedOut: true, stdout: '', stderr: '' };
  }
  const result = await run({
    args,
    cwd: repoRoot,
    timeoutMs: Math.max(1, budget.deadline - Date.now()),
    killGraceMs: budget.killGraceMs,
  });
  printCapturedOutput(result);
  return result;
}

function containerIds(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Remove the containers, network, and volume of one Compose project inside one deadline.
 * List the project containers, force-remove their ids, then down the project.
 */
export async function runTeardownSequence(
  projectName: string,
  budget: { timeoutMs: number; killGraceMs: number },
  run: CommandRunner
): Promise<CommandOutcome> {
  const commands = teardownProjectCommands(projectName);
  const teardownBudget: TeardownBudget = {
    deadline: Date.now() + budget.timeoutMs,
    killGraceMs: budget.killGraceMs,
  };

  const list = await runTeardownStep(commands.listContainers, teardownBudget, run);
  if (isFailedStep(list)) return commandOutcome(list);

  const ids = containerIds(list.stdout);
  if (ids.length > 0) {
    const remove = await runTeardownStep(commands.removeContainers(ids), teardownBudget, run);
    if (isFailedStep(remove)) return commandOutcome(remove);
  }

  return commandOutcome(await runTeardownStep(commands.down, teardownBudget, run));
}

/**
 * Build the codegen image in the fixed build project, then run codegen in the per-run project.
 * Both steps share one deadline. A build failure or timeout returns without starting a container.
 */
export async function runContainerSequence(
  projectName: string,
  budget: { timeoutMs: number; killGraceMs: number },
  run: CommandRunner
): Promise<CommandOutcome> {
  const deadline = Date.now() + budget.timeoutMs;
  const build = await run({
    args: containerBuildCommand(),
    cwd: repoRoot,
    timeoutMs: Math.max(1, deadline - Date.now()),
    killGraceMs: budget.killGraceMs,
  });
  printCapturedOutput(build);
  if (isFailedStep(build)) return commandOutcome(build);

  if (Date.now() >= deadline) return { exitCode: TIMEOUT_EXIT_CODE, timedOut: true };
  const result = await run({
    args: containerRunCommand(projectName),
    cwd: repoRoot,
    timeoutMs: Math.max(1, deadline - Date.now()),
    killGraceMs: budget.killGraceMs,
  });
  printCapturedOutput(result);
  return commandOutcome(result);
}

function defaultDeps(): CodegenDeps {
  const image = codegenImageTag(repoRoot);
  return {
    env: process.env,
    readStagedCodegenInputs: () => readStagedCodegenInputs(repoRoot),
    createProjectName: () => `convex-codegen-${randomUUID().replaceAll('-', '').slice(0, 8)}`,
    probeDocker: async ({ timeoutMs, killGraceMs }) => {
      const result = await runBoundedCommand({
        args: ['docker', 'info'],
        cwd: repoRoot,
        timeoutMs,
        killGraceMs,
        output: 'ignore',
      });
      return !result.timedOut && result.exitCode === 0;
    },
    spawnContainer: ({ projectName, timeoutMs, killGraceMs }) =>
      runContainerSequence(projectName, { timeoutMs, killGraceMs }, (input) =>
        runBoundedCommand({ ...input, env: { ...process.env, CONVEX_CODEGEN_IMAGE: image } })
      ),
    teardownContainer: ({ projectName, timeoutMs, killGraceMs }) =>
      runTeardownSequence(projectName, { timeoutMs, killGraceMs }, runBoundedCommand),
    spawnTurboHost: ({ timeoutMs, killGraceMs }) =>
      runReportedCommand({
        args: TURBO_HOST_CODEGEN_COMMAND,
        cwd: repoRoot,
        timeoutMs,
        killGraceMs,
      }),
    spawnConvexHost: ({ timeoutMs, killGraceMs }) => {
      applyConvexDevEnvDefaults();
      return runReportedCommand({
        ...convexHostCodegenSpawnOptions(process.env),
        timeoutMs,
        killGraceMs,
      });
    },
    warn: (message) => console.warn(message),
  };
}

async function main(): Promise<number> {
  const entry = resolveCodegenEntry(process.argv);
  if (entry === 'host') return runHostCodegen(defaultDeps());
  if (entry === 'staged') return runStagedCodegen(defaultDeps());
  if (entry === 'strict') {
    return runCodegen(defaultDeps(), {
      timeouts: EXPLICIT_TIMEOUTS,
      onTimeout: 'fail',
      onSkip: 'fail',
    });
  }
  return runCodegen(defaultDeps(), { timeouts: EXPLICIT_TIMEOUTS, onTimeout: 'fail' });
}

if (import.meta.main) {
  process.exit(await main());
}
