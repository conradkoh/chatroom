import { describe, expect, it } from 'bun:test';

import {
  CONTAINER_CODEGEN_COMMAND,
  CONTAINER_TEARDOWN_COMMAND,
  type CodegenDeps,
  resolveCodegenEntry,
  resolveCodegenMode,
  runCodegen,
  TURBO_HOST_CODEGEN_COMMAND,
} from './convex-codegen';

/** Literal warning line expected from a skipped run. */
const EXPECTED_SKIP_WARNING =
  '⚠️  Convex codegen skipped: Docker is unreachable and no Convex deployment is selected. The commit continues; start Docker or set a deployment, then run pnpm codegen.';

/** Literal warning line expected when the Compose teardown fails. */
const EXPECTED_TEARDOWN_WARNING =
  '⚠️  Convex codegen cleanup failed with exit code 1. Run docker compose down --volumes --remove-orphans --rmi local to remove leftover Compose resources.';

describe('resolveCodegenEntry', () => {
  it('runs host codegen directly for the turbo task when --host is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts', '--host'])).toBe('host');
  });

  it('dispatches on Docker and env when no flag is passed', () => {
    expect(resolveCodegenEntry(['bun', 'scripts/convex-codegen.ts'])).toBe('dispatch');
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

describe('codegen paths', () => {
  it('rebuilds the container recipe so convex changes reach the image', () => {
    expect(CONTAINER_CODEGEN_COMMAND).toEqual([
      'docker',
      'compose',
      'run',
      '--rm',
      '--build',
      'codegen',
    ]);
  });

  it('tears down the Compose project and its local images', () => {
    expect(CONTAINER_TEARDOWN_COMMAND).toEqual([
      'docker',
      'compose',
      'down',
      '--volumes',
      '--remove-orphans',
      '--rmi',
      'local',
    ]);
  });

  it('keeps the host fallback on the turbo backend task', () => {
    expect(TURBO_HOST_CODEGEN_COMMAND).toEqual([
      'pnpm',
      'turbo',
      'run',
      'codegen',
      '--filter=@workspace/backend',
      '--output-logs=errors-only',
    ]);
  });
});

function fakeDeps(overrides: Partial<CodegenDeps> = {}) {
  const calls: string[] = [];
  const warnings: string[] = [];
  const deps: CodegenDeps = {
    env: {},
    probeDocker: () => true,
    spawnContainer: async () => {
      calls.push('container');
      return 0;
    },
    teardownContainer: async () => {
      calls.push('teardown');
      return 0;
    },
    spawnHost: async () => {
      calls.push('host');
      return 0;
    },
    warn: (message) => warnings.push(message),
    ...overrides,
  };
  return { deps, calls, warnings };
}

describe('runCodegen', () => {
  it('runs the container path then teardown when Docker is reachable', async () => {
    const { deps, calls, warnings } = fakeDeps();

    expect(await runCodegen(deps)).toBe(0);
    expect(calls).toEqual(['container', 'teardown']);
    expect(warnings).toEqual([]);
  });

  it('runs teardown and keeps a non-zero codegen exit status', async () => {
    const { deps, calls, warnings } = fakeDeps({
      spawnContainer: async () => {
        calls.push('container');
        return 7;
      },
    });

    expect(await runCodegen(deps)).toBe(7);
    expect(calls).toEqual(['container', 'teardown']);
    expect(warnings).toEqual([]);
  });

  it('warns and keeps the codegen exit status when teardown fails', async () => {
    const { deps, calls, warnings } = fakeDeps({
      teardownContainer: async () => {
        calls.push('teardown');
        return 1;
      },
    });

    expect(await runCodegen(deps)).toBe(0);
    expect(calls).toEqual(['container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_TEARDOWN_WARNING]);
  });

  it('warns and keeps a non-zero codegen exit status when teardown fails', async () => {
    const { deps, calls, warnings } = fakeDeps({
      spawnContainer: async () => {
        calls.push('container');
        return 7;
      },
      teardownContainer: async () => {
        calls.push('teardown');
        return 1;
      },
    });

    expect(await runCodegen(deps)).toBe(7);
    expect(calls).toEqual(['container', 'teardown']);
    expect(warnings).toEqual([EXPECTED_TEARDOWN_WARNING]);
  });

  it('reports the teardown exit code in the cleanup warning', async () => {
    const { deps, warnings } = fakeDeps({
      teardownContainer: async () => 3,
    });

    expect(await runCodegen(deps)).toBe(0);
    expect(warnings).toEqual([
      '⚠️  Convex codegen cleanup failed with exit code 3. Run docker compose down --volumes --remove-orphans --rmi local to remove leftover Compose resources.',
    ]);
  });

  it('runs only the host path when Docker is unreachable with a selection', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: { CONVEX_DEPLOYMENT: 'local:local-acme-demo' },
      probeDocker: () => false,
    });

    expect(await runCodegen(deps)).toBe(0);
    expect(calls).toEqual(['host']);
    expect(warnings).toEqual([]);
  });

  it('takes the host path inside the container self-hosted environment without a second container', async () => {
    const { deps, calls, warnings } = fakeDeps({
      env: {
        CONVEX_SELF_HOSTED_URL: 'http://convex-backend:3210',
        CONVEX_SELF_HOSTED_ADMIN_KEY: 'fake-admin-key',
      },
      probeDocker: () => false,
    });

    expect(await runCodegen(deps)).toBe(0);
    expect(calls).toEqual(['host']);
    expect(warnings).toEqual([]);
  });

  it('warns once on one line and exits 0 when no path is available', async () => {
    const { deps, calls, warnings } = fakeDeps({ probeDocker: () => false });

    expect(await runCodegen(deps)).toBe(0);
    expect(calls).toEqual([]);
    expect(warnings).toEqual([EXPECTED_SKIP_WARNING]);
  });

  it('propagates the exit code of the selected path', async () => {
    const containerDeps = fakeDeps({ spawnContainer: async () => 7 }).deps;
    expect(await runCodegen(containerDeps)).toBe(7);

    const hostDeps = fakeDeps({
      env: { CONVEX_DEPLOY_KEY: 'dev:fake-not-a-real-key' },
      probeDocker: () => false,
      spawnHost: async () => 9,
    }).deps;
    expect(await runCodegen(hostDeps)).toBe(9);
  });
});
