import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import {
  type BoundedCommandResult,
  type CodegenDeps,
  type CodegenEnv,
  CODEGEN_BUILD_PROJECT,
  type CommandOutcome,
  type CommandRunner,
  codegenImageTag,
  convexHostCodegenSpawnOptions,
  containerBuildCommand,
  containerRunCommand,
  EXPLICIT_TIMEOUTS,
  HOST_CODEGEN_COMMAND,
  HOOK_TIMEOUTS,
  type ProjectBudget,
  projectLabelFilter,
  readStagedCodegenInputs,
  resolveCodegenEntry,
  resolveCodegenMode,
  resolveHostTimeoutMs,
  type RunCodegenOptions,
  runBoundedCommand,
  runCodegen,
  runContainerSequence,
  runHostCodegen,
  runStagedCodegen,
  runTeardownSequence,
  type StepBudget,
  teardownProjectCommands,
  TIMEOUT_EXIT_CODE,
  TURBO_HOST_CODEGEN_COMMAND,
} from './convex-codegen';

/** Literal warning line expected from a skipped run. */
const EXPECTED_SKIP_WARNING =
  '⚠️  Convex codegen skipped: Docker is unreachable and no Convex deployment is selected. The commit continues; start Docker or set a deployment, then run pnpm codegen.';

/** Literal warning line expected when the opt-out skips staged inputs. */
const EXPECTED_SKIP_BY_ENV_WARNING =
  '⚠️  Convex codegen skipped: CONVEX_CODEGEN_SKIP is set and staged codegen inputs changed. The commit continues; run pnpm codegen before you push.';

const EXPECTED_HOOK_CONTAINER_TIMEOUT_WARNING =
  '⚠️  Convex codegen timed out after 80s in the container and was stopped. Run pnpm codegen before you push.';

const EXPECTED_EXPLICIT_CONTAINER_TIMEOUT_WARNING =
  '⚠️  Convex codegen timed out after 300s in the container and was stopped. Run pnpm codegen before you push.';

const EXPECTED_HOOK_HOST_TIMEOUT_WARNING =
  '⚠️  Convex codegen timed out after 60s on the host and was stopped. Run pnpm codegen before you push.';

const EXPECTED_EXPLICIT_HOST_TIMEOUT_WARNING =
  '⚠️  Convex codegen timed out after 180s on the host and was stopped. Run pnpm codegen before you push.';

const PROJECT_NAME = 'convex-codegen-abcd1234';

const EXPECTED_TEARDOWN_WARNING =
  '⚠️  Convex codegen cleanup failed with exit code 1. Run docker rm --force $(docker ps -aq --filter label=com.docker.compose.project=convex-codegen-abcd1234) and docker compose -p convex-codegen-abcd1234 down --volumes --remove-orphans to remove leftover Compose resources.';

const EXPECTED_TEARDOWN_WARNING_EXIT_3 =
  '⚠️  Convex codegen cleanup failed with exit code 3. Run docker rm --force $(docker ps -aq --filter label=com.docker.compose.project=convex-codegen-abcd1234) and docker compose -p convex-codegen-abcd1234 down --volumes --remove-orphans to remove leftover Compose resources.';

const HOOK_OPTIONS: RunCodegenOptions = { timeouts: HOOK_TIMEOUTS, onTimeout: 'skip' };
const EXPLICIT_OPTIONS: RunCodegenOptions = { timeouts: EXPLICIT_TIMEOUTS, onTimeout: 'fail' };

describe('resolveCodegenEntry', () => {
  it('runs host codegen directly for the turbo task when --host is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--host'])).toBe('host');
  });

  it('runs the staged gate when --staged is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--staged'])).toBe('staged');
  });

  it('dispatches on Docker and env when no flag is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts'])).toBe('dispatch');
  });

  it('prefers --host over --staged', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--staged', '--host'])).toBe(
      'host'
    );
  });

  it('runs the strict gate when --strict is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--strict'])).toBe('strict');
  });

  it('prefers --host and --staged over --strict', () => {
    expect(
      resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--staged', '--strict', '--host'])
    ).toBe('host');
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--staged', '--strict'])).toBe(
      'staged'
    );
  });
});

describe('resolveCodegenMode', () => {
  it('prefers the container when Docker is reachable', () => {
    expect(resolveCodegenMode({ dockerAvailable: true, env: {} })).toBe('container');
    expect(
      resolveCodegenMode({
        dockerAvailable: true,
        env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      })
    ).toBe('container');
  });

  it('falls back to host codegen when Docker is unreachable and a selection exists', () => {
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      })
    ).toBe('host');
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: { CONVEX_DEPLOY_KEY: 'dev:fake-not-a-real-key' },
      })
    ).toBe('host');
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: {
          CONVEX_SELF_HOSTED_URL: 'http://convex-backend:3210',
          CONVEX_SELF_HOSTED_ADMIN_KEY: 'fake-admin-key',
        },
      })
    ).toBe('host');
  });

  it('skips when Docker is unreachable and no complete selection exists', () => {
    expect(resolveCodegenMode({ dockerAvailable: false, env: {} })).toBe('skip');
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: { CONVEX_DEPLOYMENT: '', CONVEX_DEPLOY_KEY: '' },
      })
    ).toBe('skip');
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: { CONVEX_SELF_HOSTED_URL: 'http://convex-backend:3210' },
      })
    ).toBe('skip');
    expect(
      resolveCodegenMode({
        dockerAvailable: false,
        env: { CONVEX_SELF_HOSTED_ADMIN_KEY: 'fake-admin-key' },
      })
    ).toBe('skip');
  });
});

describe('codegen commands', () => {
  it('builds the codegen image in the fixed build project', () => {
    expect(CODEGEN_BUILD_PROJECT).toBe('convex-codegen-build');
    expect(containerBuildCommand()).toEqual([
      'docker',
      'compose',
      '-p',
      'convex-codegen-build',
      'build',
      'codegen',
    ]);
  });

  it('runs codegen in one per-run project without rebuilding the image', () => {
    const command = containerRunCommand('convex-codegen-abcd1234');

    expect(command).toEqual([
      'docker',
      'compose',
      '-p',
      'convex-codegen-abcd1234',
      'run',
      '--rm',
      'codegen',
    ]);
    expect(command).not.toContain('--build');
  });

  it('builds the label-filtered teardown commands without image removal', () => {
    const commands = teardownProjectCommands('convex-codegen-abcd1234');

    expect(commands.listContainers).toEqual([
      'docker',
      'ps',
      '-aq',
      '--filter',
      'label=com.docker.compose.project=convex-codegen-abcd1234',
    ]);
    expect(commands.removeContainers(['a', 'b'])).toEqual(['docker', 'rm', '--force', 'a', 'b']);
    expect(commands.down).toEqual([
      'docker',
      'compose',
      '-p',
      'convex-codegen-abcd1234',
      'down',
      '--volumes',
      '--remove-orphans',
    ]);
    expect(projectLabelFilter('convex-codegen-abcd1234')).toBe(
      'label=com.docker.compose.project=convex-codegen-abcd1234'
    );
    expect(JSON.stringify(commands)).not.toContain('--rmi');
  });

  it('keeps the host commands unchanged', () => {
    expect(TURBO_HOST_CODEGEN_COMMAND).toEqual([
      'pnpm',
      'turbo',
      'run',
      'codegen',
      '--filter=@workspace/backend',
      '--output-logs=errors-only',
    ]);
    expect(HOST_CODEGEN_COMMAND).toEqual([
      'pnpm',
      'exec',
      'convex',
      'codegen',
      '--typecheck',
      'disable',
    ]);
  });
});

describe('codegenImageTag', () => {
  it('is stable for one checkout and different across checkouts', () => {
    const first = codegenImageTag('/checkouts/alpha');

    expect(codegenImageTag('/checkouts/alpha')).toBe(first);
    expect(codegenImageTag('/checkouts/beta')).not.toBe(first);
  });

  it('formats the checkout key as 12 hex characters', () => {
    expect(codegenImageTag('/checkouts/alpha')).toMatch(/^next-convex-codegen:[0-9a-f]{12}$/);
  });
});

describe('convexHostCodegenSpawnOptions', () => {
  const base = { TZ: 'Asia/Singapore', PATH: '/bin' };

  it('runs convex codegen in services/backend without TZ', () => {
    const options = convexHostCodegenSpawnOptions(base);

    expect(options.args).toEqual([...HOST_CODEGEN_COMMAND]);
    expect(options.cwd.endsWith('services/backend')).toBe(true);
    expect(options.env).toEqual({ PATH: '/bin' });
  });

  it('does not mutate the base env', () => {
    convexHostCodegenSpawnOptions(base);

    expect(base.TZ).toBe('Asia/Singapore');
  });
});

describe('resolveHostTimeoutMs', () => {
  it('applies no second timeout inside the container', () => {
    expect(
      resolveHostTimeoutMs({ CONVEX_CODEGEN_IN_CONTAINER: '1' }, HOOK_TIMEOUTS)
    ).toBeUndefined();
  });

  it('uses the host budget outside the container', () => {
    expect(resolveHostTimeoutMs({}, HOOK_TIMEOUTS)).toBe(HOOK_TIMEOUTS.hostMs);
    expect(resolveHostTimeoutMs({ CONVEX_CODEGEN_IN_CONTAINER: '0' }, EXPLICIT_TIMEOUTS)).toBe(
      EXPLICIT_TIMEOUTS.hostMs
    );
  });
});

describe('timeout budgets', () => {
  it('pins the timeout exit code and the hook and explicit budgets', () => {
    expect(TIMEOUT_EXIT_CODE).toBe(124);
    expect(HOOK_TIMEOUTS).toEqual({
      probeMs: 10_000,
      containerMs: 80_000,
      teardownMs: 15_000,
      hostMs: 60_000,
      killGraceMs: 3_000,
    });
    expect(EXPLICIT_TIMEOUTS).toEqual({
      probeMs: 10_000,
      containerMs: 300_000,
      teardownMs: 15_000,
      hostMs: 180_000,
      killGraceMs: 3_000,
    });
  });
});

type FakeDepsOptions = {
  env?: CodegenEnv;
  stagedInputs?: string[] | null;
  probeDockerResult?: boolean;
  containerOutcome?: CommandOutcome;
  teardownOutcome?: CommandOutcome;
  turboHostOutcome?: CommandOutcome;
  convexHostOutcome?: CommandOutcome;
};

function fakeDeps(options: FakeDepsOptions = {}) {
  const calls: string[] = [];
  const warnings: string[] = [];
  const budgets: {
    probe?: StepBudget;
    container?: ProjectBudget;
    teardown?: ProjectBudget;
    turboHost?: { timeoutMs: number | undefined; killGraceMs: number };
    convexHost?: { timeoutMs: number | undefined; killGraceMs: number };
  } = {};
  const stagedInputs =
    options.stagedInputs === undefined
      ? ['services/backend/convex/schema.ts']
      : options.stagedInputs;
  const deps: CodegenDeps = {
    env: options.env ?? {},
    readStagedCodegenInputs: async () => {
      calls.push('staged');
      return stagedInputs;
    },
    createProjectName: () => PROJECT_NAME,
    probeDocker: async (budget) => {
      calls.push('probe');
      budgets.probe = budget;
      return options.probeDockerResult ?? true;
    },
    spawnContainer: async (budget) => {
      calls.push('container');
      budgets.container = budget;
      return options.containerOutcome ?? { exitCode: 0, timedOut: false };
    },
    teardownContainer: async (budget) => {
      calls.push('teardown');
      budgets.teardown = budget;
      return options.teardownOutcome ?? { exitCode: 0, timedOut: false };
    },
    spawnTurboHost: async (budget) => {
      calls.push('turbo-host');
      budgets.turboHost = budget;
      return options.turboHostOutcome ?? { exitCode: 0, timedOut: false };
    },
    spawnConvexHost: async (budget) => {
      calls.push('convex-host');
      budgets.convexHost = budget;
      return options.convexHostOutcome ?? { exitCode: 0, timedOut: false };
    },
    warn: (message) => warnings.push(message),
  };
  return { deps, calls, warnings, budgets };
}

describe('runStagedCodegen', () => {
  it('skips without output when no codegen input is staged', async () => {
    const { deps, calls, warnings } = fakeDeps({ stagedInputs: [] });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged']);
    expect(warnings).toEqual([]);
  });

  it('runs the dispatch path when the staged query fails', async () => {
    const { deps, calls, warnings } = fakeDeps({ stagedInputs: null });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged', 'probe', 'container', 'teardown']);
    expect(warnings).toEqual([]);
  });

  it('honors CONVEX_CODEGEN_SKIP=1 when codegen inputs are staged', async () => {
    const { deps, calls, warnings } = fakeDeps({ env: { CONVEX_CODEGEN_SKIP: '1' } });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged']);
    expect(warnings).toEqual([EXPECTED_SKIP_BY_ENV_WARNING]);
  });

  it('stays silent for CONVEX_CODEGEN_SKIP=1 when no codegen input is staged', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: { CONVEX_CODEGEN_SKIP: '1' },
      stagedInputs: [],
    });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged']);
    expect(warnings).toEqual([]);
  });

  it('honors CONVEX_CODEGEN_SKIP=1 when the staged query fails', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: { CONVEX_CODEGEN_SKIP: '1' },
      stagedInputs: null,
    });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged']);
    expect(warnings).toEqual([EXPECTED_SKIP_BY_ENV_WARNING]);
  });

  it('runs the container path with the hook budget when codegen inputs are staged', async () => {
    const { deps, calls, warnings, budgets } = fakeDeps();

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged', 'probe', 'container', 'teardown']);
    expect(warnings).toEqual([]);
    expect(budgets.container).toEqual({
      projectName: PROJECT_NAME,
      timeoutMs: HOOK_TIMEOUTS.containerMs,
      killGraceMs: HOOK_TIMEOUTS.killGraceMs,
    });
  });

  it('skips a hook timeout with one warning and exit 0', async () => {
    const { deps, calls, warnings } = fakeDeps({
      containerOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runStagedCodegen(deps)).toBe(0);
    expect(calls).toEqual(['staged', 'probe', 'container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_HOOK_CONTAINER_TIMEOUT_WARNING]);
  });

  it('propagates a non-zero codegen exit status from the hook path', async () => {
    const { deps } = fakeDeps({ containerOutcome: { exitCode: 7, timedOut: false } });

    expect(await runStagedCodegen(deps)).toBe(7);
  });
});

describe('runCodegen', () => {
  it('runs the container path then teardown when Docker is reachable', async () => {
    const { deps, calls, warnings } = fakeDeps();

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([]);
  });

  it('passes one per-run project and the step budgets to the container and teardown steps', async () => {
    const { deps, budgets } = fakeDeps();

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(0);
    expect(budgets.container).toEqual({
      projectName: PROJECT_NAME,
      timeoutMs: EXPLICIT_TIMEOUTS.containerMs,
      killGraceMs: EXPLICIT_TIMEOUTS.killGraceMs,
    });
    expect(budgets.teardown).toEqual({
      projectName: PROJECT_NAME,
      timeoutMs: EXPLICIT_TIMEOUTS.teardownMs,
      killGraceMs: EXPLICIT_TIMEOUTS.killGraceMs,
    });
  });

  it('runs teardown and keeps a non-zero codegen exit status', async () => {
    const { deps, calls, warnings } = fakeDeps({
      containerOutcome: { exitCode: 7, timedOut: false },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(7);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([]);
  });

  it('warns and keeps the codegen exit status when teardown fails', async () => {
    const { deps, calls, warnings } = fakeDeps({
      teardownOutcome: { exitCode: 1, timedOut: false },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_TEARDOWN_WARNING]);
  });

  it('warns and keeps a non-zero codegen exit status when teardown fails', async () => {
    const { deps, calls, warnings } = fakeDeps({
      containerOutcome: { exitCode: 7, timedOut: false },
      teardownOutcome: { exitCode: 1, timedOut: false },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(7);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_TEARDOWN_WARNING]);
  });

  it('reports the teardown exit code in the cleanup warning', async () => {
    const { deps, warnings } = fakeDeps({
      teardownOutcome: { exitCode: 3, timedOut: false },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(0);
    expect(warnings).toEqual([EXPECTED_TEARDOWN_WARNING_EXIT_3]);
  });

  it('tears down and exits 0 with a timeout warning when the container times out in the hook', async () => {
    const { deps, calls, warnings } = fakeDeps({
      containerOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_HOOK_CONTAINER_TIMEOUT_WARNING]);
  });

  it('tears down and exits 124 with a timeout warning when the container times out on an explicit run', async () => {
    const { deps, calls, warnings } = fakeDeps({
      containerOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(124);
    expect(calls).toEqual(['probe', 'container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_EXPLICIT_CONTAINER_TIMEOUT_WARNING]);
  });

  it('warns for a failed teardown after a container timeout and keeps the timeout status', async () => {
    const explicit = fakeDeps({
      containerOutcome: { exitCode: 143, timedOut: true },
      teardownOutcome: { exitCode: 1, timedOut: false },
    });
    expect(await runCodegen(explicit.deps, EXPLICIT_OPTIONS)).toBe(124);
    expect(explicit.warnings).toEqual([
      EXPECTED_TEARDOWN_WARNING,
      EXPECTED_EXPLICIT_CONTAINER_TIMEOUT_WARNING,
    ]);

    const hook = fakeDeps({
      containerOutcome: { exitCode: 143, timedOut: true },
      teardownOutcome: { exitCode: 1, timedOut: false },
    });
    expect(await runCodegen(hook.deps, HOOK_OPTIONS)).toBe(0);
    expect(hook.warnings).toEqual([
      EXPECTED_TEARDOWN_WARNING,
      EXPECTED_HOOK_CONTAINER_TIMEOUT_WARNING,
    ]);
  });

  it('bounds the Docker probe with the probe budget', async () => {
    const { deps, budgets, warnings } = fakeDeps({ probeDockerResult: false });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(budgets.probe).toEqual({
      timeoutMs: HOOK_TIMEOUTS.probeMs,
      killGraceMs: HOOK_TIMEOUTS.killGraceMs,
    });
    expect(warnings).toEqual([EXPECTED_SKIP_WARNING]);
  });

  it('falls back to the host path when the bounded probe reports no Docker', async () => {
    const { deps, calls, budgets } = fakeDeps({
      env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      probeDockerResult: false,
    });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(budgets.probe).toEqual({
      timeoutMs: HOOK_TIMEOUTS.probeMs,
      killGraceMs: HOOK_TIMEOUTS.killGraceMs,
    });
    expect(calls).toEqual(['probe', 'turbo-host']);
  });

  it('runs only the host path when Docker is unreachable with a selection', async () => {
    const { deps, calls, warnings, budgets } = fakeDeps({
      env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      probeDockerResult: false,
    });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'turbo-host']);
    expect(warnings).toEqual([]);
    expect(budgets.turboHost).toEqual({
      timeoutMs: HOOK_TIMEOUTS.hostMs,
      killGraceMs: HOOK_TIMEOUTS.killGraceMs,
    });
  });

  it('takes the host path inside the container self-hosted environment without a second container', async () => {
    const { deps, calls, warnings, budgets } = fakeDeps({
      env: {
        CONVEX_SELF_HOSTED_URL: 'http://convex-backend:3210',
        CONVEX_SELF_HOSTED_ADMIN_KEY: 'fake-admin-key',
        CONVEX_CODEGEN_IN_CONTAINER: '1',
      },
      probeDockerResult: false,
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'turbo-host']);
    expect(warnings).toEqual([]);
    expect(budgets.turboHost).toEqual({
      timeoutMs: undefined,
      killGraceMs: EXPLICIT_TIMEOUTS.killGraceMs,
    });
  });

  it('exits 0 with a timeout warning when the host path times out in the hook', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      probeDockerResult: false,
      turboHostOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe', 'turbo-host']);
    expect(warnings).toEqual([EXPECTED_HOOK_HOST_TIMEOUT_WARNING]);
  });

  it('exits 124 with a timeout warning when the host path times out on an explicit run', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      probeDockerResult: false,
      turboHostOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runCodegen(deps, EXPLICIT_OPTIONS)).toBe(124);
    expect(calls).toEqual(['probe', 'turbo-host']);
    expect(warnings).toEqual([EXPECTED_EXPLICIT_HOST_TIMEOUT_WARNING]);
  });

  it('warns once on one line and exits 0 when no path is available', async () => {
    const { deps, calls, warnings } = fakeDeps({ probeDockerResult: false });

    expect(await runCodegen(deps, HOOK_OPTIONS)).toBe(0);
    expect(calls).toEqual(['probe']);
    expect(warnings).toEqual([EXPECTED_SKIP_WARNING]);
  });

  it('exits 1 with the skip warning when onSkip is fail', async () => {
    const { deps, calls, warnings } = fakeDeps({ probeDockerResult: false });

    expect(await runCodegen(deps, { ...EXPLICIT_OPTIONS, onSkip: 'fail' })).toBe(1);
    expect(calls).toEqual(['probe']);
    expect(warnings).toEqual([EXPECTED_SKIP_WARNING]);
  });

  it('exits 0 with the skip warning when onSkip is skip', async () => {
    const { deps, calls, warnings } = fakeDeps({ probeDockerResult: false });

    expect(await runCodegen(deps, { ...EXPLICIT_OPTIONS, onSkip: 'skip' })).toBe(0);
    expect(calls).toEqual(['probe']);
    expect(warnings).toEqual([EXPECTED_SKIP_WARNING]);
  });

  it('propagates the exit code of the selected path', async () => {
    const container = fakeDeps({ containerOutcome: { exitCode: 7, timedOut: false } });
    expect(await runCodegen(container.deps, EXPLICIT_OPTIONS)).toBe(7);

    const host = fakeDeps({
      env: { CONVEX_DEPLOY_KEY: 'dev:fake-not-a-real-key' },
      probeDockerResult: false,
      turboHostOutcome: { exitCode: 9, timedOut: false },
    });
    expect(await runCodegen(host.deps, EXPLICIT_OPTIONS)).toBe(9);
  });
});

describe('runHostCodegen', () => {
  it('runs convex codegen with the explicit host budget', async () => {
    const { deps, calls, warnings, budgets } = fakeDeps();

    expect(await runHostCodegen(deps)).toBe(0);
    expect(calls).toEqual(['convex-host']);
    expect(warnings).toEqual([]);
    expect(budgets.convexHost).toEqual({
      timeoutMs: EXPLICIT_TIMEOUTS.hostMs,
      killGraceMs: EXPLICIT_TIMEOUTS.killGraceMs,
    });
  });

  it('exits 124 with a timeout warning when the host path times out on --host', async () => {
    const { deps, warnings } = fakeDeps({
      convexHostOutcome: { exitCode: 143, timedOut: true },
    });

    expect(await runHostCodegen(deps)).toBe(124);
    expect(warnings).toEqual([EXPECTED_EXPLICIT_HOST_TIMEOUT_WARNING]);
  });

  it('applies no timeout inside the container', async () => {
    const { deps, budgets } = fakeDeps({ env: { CONVEX_CODEGEN_IN_CONTAINER: '1' } });

    expect(await runHostCodegen(deps)).toBe(0);
    expect(budgets.convexHost).toEqual({
      timeoutMs: undefined,
      killGraceMs: EXPLICIT_TIMEOUTS.killGraceMs,
    });
  });

  it('propagates a non-zero host exit status', async () => {
    const { deps } = fakeDeps({ convexHostOutcome: { exitCode: 9, timedOut: false } });

    expect(await runHostCodegen(deps)).toBe(9);
  });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const STAGED_BASELINE_FILES: Record<string, string> = {
  'README.md': '# readme\n',
  'pnpm-lock.yaml': 'lockfileVersion: 9\n',
  'services/backend/package.json': '{"name":"backend"}\n',
  'services/backend/convex/schema.ts': 'export default {};\n',
  'services/backend/convex/sessions.ts': 'export const sessions = 1;\n',
  'services/backend/convex/_generated/api.d.ts': 'export declare const api: {};\n',
};

function runGit(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

function writeRepoFile(root: string, filePath: string, content: string): void {
  const absolutePath = join(root, filePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content);
}

describe('readStagedCodegenInputs', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'codegen-staged-'));
    runGit(root, 'init', '-q', '-b', 'master');
    for (const [filePath, content] of Object.entries(STAGED_BASELINE_FILES)) {
      writeRepoFile(root, filePath, content);
    }
    runGit(root, 'add', '-A');
    runGit(root, 'commit', '-q', '-m', 'baseline');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('returns an empty list when only a non-input file is staged', async () => {
    writeRepoFile(root, 'README.md', '# changed\n');
    runGit(root, 'add', 'README.md');

    expect(await readStagedCodegenInputs(root)).toEqual([]);
  });

  it('returns a staged convex source file', async () => {
    writeRepoFile(root, 'services/backend/convex/schema.ts', 'export default { tables: {} };\n');
    runGit(root, 'add', 'services/backend/convex/schema.ts');

    expect(await readStagedCodegenInputs(root)).toEqual(['services/backend/convex/schema.ts']);
  });

  it('ignores staged generated bindings', async () => {
    writeRepoFile(
      root,
      'services/backend/convex/_generated/api.d.ts',
      'export declare const api: { x: 1 };\n'
    );
    runGit(root, 'add', 'services/backend/convex/_generated/api.d.ts');

    expect(await readStagedCodegenInputs(root)).toEqual([]);
  });

  it('returns a staged lockfile', async () => {
    writeRepoFile(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\n# updated\n');
    runGit(root, 'add', 'pnpm-lock.yaml');

    expect(await readStagedCodegenInputs(root)).toEqual(['pnpm-lock.yaml']);
  });

  it('returns a staged backend package manifest', async () => {
    writeRepoFile(root, 'services/backend/package.json', '{"name":"backend","scripts":{}}\n');
    runGit(root, 'add', 'services/backend/package.json');

    expect(await readStagedCodegenInputs(root)).toEqual(['services/backend/package.json']);
  });

  it('returns a deleted convex file', async () => {
    runGit(root, 'rm', '-q', 'services/backend/convex/sessions.ts');

    expect(await readStagedCodegenInputs(root)).toEqual(['services/backend/convex/sessions.ts']);
  });

  it('returns null when the git query fails', async () => {
    const nonRepo = mkdtempSync(join(tmpdir(), 'codegen-non-repo-'));
    try {
      expect(await readStagedCodegenInputs(nonRepo)).toBeNull();
    } finally {
      rmSync(nonRepo, { recursive: true, force: true });
    }
  });
});

const TEARDOWN_BUDGET = { timeoutMs: 15_000, killGraceMs: 1_000 };

function fakeTeardownRunner(scripted: readonly Partial<BoundedCommandResult>[]) {
  const calls: string[][] = [];
  const run: CommandRunner = async (input) => {
    calls.push([...input.args]);
    const next = scripted[calls.length - 1];
    if (!next) throw new Error(`unexpected teardown command: ${input.args.join(' ')}`);
    return { exitCode: 0, timedOut: false, stdout: '', stderr: '', ...next };
  };
  return { run, calls };
}

describe('runTeardownSequence', () => {
  const listCommand = [
    'docker',
    'ps',
    '-aq',
    '--filter',
    `label=com.docker.compose.project=${PROJECT_NAME}`,
  ];
  const downCommand = [
    'docker',
    'compose',
    '-p',
    PROJECT_NAME,
    'down',
    '--volumes',
    '--remove-orphans',
  ];

  it('force-removes the project containers then downs the project', async () => {
    const { run, calls } = fakeTeardownRunner([{ stdout: 'aaa\nbbb\n' }, {}, {}]);

    expect(await runTeardownSequence(PROJECT_NAME, TEARDOWN_BUDGET, run)).toEqual({
      exitCode: 0,
      timedOut: false,
    });
    expect(calls).toEqual([listCommand, ['docker', 'rm', '--force', 'aaa', 'bbb'], downCommand]);
  });

  it('downs the project without removal when no container exists', async () => {
    const { run, calls } = fakeTeardownRunner([{ stdout: '' }, {}]);

    expect(await runTeardownSequence(PROJECT_NAME, TEARDOWN_BUDGET, run)).toEqual({
      exitCode: 0,
      timedOut: false,
    });
    expect(calls).toEqual([listCommand, downCommand]);
  });

  it('stops and returns the exit code when the container list fails', async () => {
    const { run, calls } = fakeTeardownRunner([{ exitCode: 3 }]);

    expect(await runTeardownSequence(PROJECT_NAME, TEARDOWN_BUDGET, run)).toEqual({
      exitCode: 3,
      timedOut: false,
    });
    expect(calls).toEqual([listCommand]);
  });

  it('stops and returns the exit code when container removal fails', async () => {
    const { run, calls } = fakeTeardownRunner([{ stdout: 'aaa\n' }, { exitCode: 7 }]);

    expect(await runTeardownSequence(PROJECT_NAME, TEARDOWN_BUDGET, run)).toEqual({
      exitCode: 7,
      timedOut: false,
    });
    expect(calls).toEqual([listCommand, ['docker', 'rm', '--force', 'aaa']]);
  });

  it('reports timeout exit code 124 when a teardown command times out', async () => {
    const { run, calls } = fakeTeardownRunner([{ stdout: '' }, { exitCode: 143, timedOut: true }]);

    expect(await runTeardownSequence(PROJECT_NAME, TEARDOWN_BUDGET, run)).toEqual({
      exitCode: 124,
      timedOut: true,
    });
    expect(calls).toEqual([listCommand, downCommand]);
  });

  it('returns a timeout without running a command after the deadline', async () => {
    const { run, calls } = fakeTeardownRunner([]);

    expect(
      await runTeardownSequence(PROJECT_NAME, { timeoutMs: 0, killGraceMs: 1_000 }, run)
    ).toEqual({ exitCode: 124, timedOut: true });
    expect(calls).toEqual([]);
  });
});

function fakeContainerRunner(scripted: readonly Partial<BoundedCommandResult>[]) {
  const calls: { args: string[]; timeoutMs?: number; killGraceMs: number }[] = [];
  const run: CommandRunner = async (input) => {
    calls.push({
      args: [...input.args],
      timeoutMs: input.timeoutMs,
      killGraceMs: input.killGraceMs,
    });
    const next = scripted[calls.length - 1];
    if (!next) throw new Error(`unexpected container command: ${input.args.join(' ')}`);
    return { exitCode: 0, timedOut: false, stdout: '', stderr: '', ...next };
  };
  return { run, calls };
}

describe('runContainerSequence', () => {
  const buildCommand = ['docker', 'compose', '-p', 'convex-codegen-build', 'build', 'codegen'];
  const runCommand = ['docker', 'compose', '-p', PROJECT_NAME, 'run', '--rm', 'codegen'];
  const containerBudget = {
    timeoutMs: HOOK_TIMEOUTS.containerMs,
    killGraceMs: HOOK_TIMEOUTS.killGraceMs,
  };

  it('builds the image then runs codegen in the per-run project', async () => {
    const { run, calls } = fakeContainerRunner([{}, {}]);

    expect(await runContainerSequence(PROJECT_NAME, containerBudget, run)).toEqual({
      exitCode: 0,
      timedOut: false,
    });
    expect(calls.map((call) => call.args)).toEqual([buildCommand, runCommand]);
    expect(calls[0]?.timeoutMs).toBeLessThanOrEqual(HOOK_TIMEOUTS.containerMs);
    expect(calls[1]?.timeoutMs).toBeLessThanOrEqual(HOOK_TIMEOUTS.containerMs);
    expect(calls[0]?.killGraceMs).toBe(HOOK_TIMEOUTS.killGraceMs);
    expect(calls[1]?.killGraceMs).toBe(HOOK_TIMEOUTS.killGraceMs);
  });

  it('returns the build timeout without running the codegen container', async () => {
    const { run, calls } = fakeContainerRunner([{ exitCode: 143, timedOut: true }]);

    expect(await runContainerSequence(PROJECT_NAME, containerBudget, run)).toEqual({
      exitCode: 124,
      timedOut: true,
    });
    expect(calls.map((call) => call.args)).toEqual([buildCommand]);
  });

  it('returns the build failure exit code without running the codegen container', async () => {
    const { run, calls } = fakeContainerRunner([{ exitCode: 5, timedOut: false }]);

    expect(await runContainerSequence(PROJECT_NAME, containerBudget, run)).toEqual({
      exitCode: 5,
      timedOut: false,
    });
    expect(calls.map((call) => call.args)).toEqual([buildCommand]);
  });

  it('returns the run timeout after both commands', async () => {
    const { run, calls } = fakeContainerRunner([{}, { exitCode: 143, timedOut: true }]);

    expect(await runContainerSequence(PROJECT_NAME, containerBudget, run)).toEqual({
      exitCode: 124,
      timedOut: true,
    });
    expect(calls.map((call) => call.args)).toEqual([buildCommand, runCommand]);
  });

  it('returns the codegen exit code after both commands', async () => {
    const { run, calls } = fakeContainerRunner([{}, { exitCode: 7, timedOut: false }]);

    expect(await runContainerSequence(PROJECT_NAME, containerBudget, run)).toEqual({
      exitCode: 7,
      timedOut: false,
    });
    expect(calls.map((call) => call.args)).toEqual([buildCommand, runCommand]);
  });

  it('stops after the build when the shared deadline has passed', async () => {
    const { run, calls } = fakeContainerRunner([{}]);

    expect(
      await runContainerSequence(PROJECT_NAME, { timeoutMs: 0, killGraceMs: 1_000 }, run)
    ).toEqual({ exitCode: 124, timedOut: true });
    expect(calls.map((call) => call.args)).toEqual([buildCommand]);
  });
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await Bun.sleep(20);
  }
  return !isProcessAlive(pid);
}

function readPidFile(path: string): number {
  const pid = Number(readFileSync(path, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`invalid pid in ${path}`);
  }
  return pid;
}

describe('runBoundedCommand', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'codegen-command-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns exit code 0 and captures stdout', async () => {
    const result = await runBoundedCommand({
      args: [process.execPath, '-e', 'console.log("hello")'],
      cwd: tempDir,
      killGraceMs: 1_000,
    });

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toContain('hello');
  });

  it('returns the non-zero exit code and captures stderr', async () => {
    const result = await runBoundedCommand({
      args: ['sh', '-c', 'echo boom >&2; exit 7'],
      cwd: tempDir,
      killGraceMs: 1_000,
    });

    expect(result.exitCode).toBe(7);
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toContain('boom');
  });

  it('returns 127 for a missing executable', async () => {
    const result = await runBoundedCommand({
      args: ['missing-executable-for-codegen-test'],
      cwd: tempDir,
      killGraceMs: 1_000,
    });

    expect(result.exitCode).toBe(127);
    expect(result.timedOut).toBe(false);
  });

  it('does not capture output when output is ignore', async () => {
    const result = await runBoundedCommand({
      args: [process.execPath, '-e', 'console.log("ignored")'],
      cwd: tempDir,
      killGraceMs: 1_000,
      output: 'ignore',
    });

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('times out a long process and reports timedOut', async () => {
    const pidFile = join(tempDir, 'shell.pid');
    const startedAt = Date.now();
    const result = await runBoundedCommand({
      args: ['sh', '-c', 'echo $$ > "$1"; sleep 30', 'sh', pidFile],
      cwd: tempDir,
      timeoutMs: 300,
      killGraceMs: 1_000,
    });

    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(await waitForProcessExit(readPidFile(pidFile))).toBe(true);
  });

  it('kills a grandchild in the process group on timeout', async () => {
    const pidFile = join(tempDir, 'grandchild.pid');
    const result = await runBoundedCommand({
      args: ['sh', '-c', 'sleep 30 & echo $! > "$1"; wait', 'sh', pidFile],
      cwd: tempDir,
      timeoutMs: 300,
      killGraceMs: 1_000,
    });

    expect(result.timedOut).toBe(true);
    expect(await waitForProcessExit(readPidFile(pidFile))).toBe(true);
  });

  it('kills a SIGTERM-ignoring process after the kill grace', async () => {
    const pidFile = join(tempDir, 'ignore-term.pid');
    const startedAt = Date.now();
    const result = await runBoundedCommand({
      args: ['sh', '-c', 'trap "" TERM; echo $$ > "$1"; while sleep 1; do :; done', 'sh', pidFile],
      cwd: tempDir,
      timeoutMs: 200,
      killGraceMs: 400,
    });

    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(500);
    expect(await waitForProcessExit(readPidFile(pidFile))).toBe(true);
  });
});
