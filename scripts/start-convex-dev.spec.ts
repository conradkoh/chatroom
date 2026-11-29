import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'bun:test';

import type { ConvexTarget } from './convex-target';
import {
  buildConvexDevArgs,
  convexDevSpawnOptions,
  readBackendVersion,
  resolveBackendVersion,
  startConvexDev,
  writeFileAtomically,
  type BackendVersionResolution,
  type StartConvexDevDeps,
} from './start-convex-dev';

describe('Convex dev command selection', () => {
  it('pins the backend version only for local deployments', () => {
    expect(buildConvexDevArgs(true, 'precompiled-test')).toEqual([
      'pnpm',
      'exec',
      'convex',
      'dev',
      '--local-backend-version',
      'precompiled-test',
    ]);
    expect(buildConvexDevArgs(false, 'precompiled-test')).toEqual([
      'pnpm',
      'exec',
      'convex',
      'dev',
    ]);
  });

  it('appends extra args such as --once after the pinned version', () => {
    expect(buildConvexDevArgs(true, 'precompiled-test', ['--once'])).toEqual([
      'pnpm',
      'exec',
      'convex',
      'dev',
      '--local-backend-version',
      'precompiled-test',
      '--once',
    ]);
  });
});

describe('convexDevSpawnOptions', () => {
  const base = { TZ: 'Asia/Singapore', PATH: '/bin', CONVEX_NON_INTERACTIVE: 'true' };

  it('removes TZ for a local deployment and keeps the other variables', () => {
    expect(convexDevSpawnOptions(true, base).env).toEqual({
      PATH: '/bin',
      CONVEX_NON_INTERACTIVE: 'true',
    });
  });

  it('keeps TZ for a hosted deployment', () => {
    expect(convexDevSpawnOptions(false, base).env).toEqual(base);
  });

  it('runs in services/backend with inherited stdio', () => {
    const options = convexDevSpawnOptions(false, base);
    expect(options.cwd.endsWith('services/backend')).toBe(true);
    expect([options.stdin, options.stdout, options.stderr]).toEqual([
      'inherit',
      'inherit',
      'inherit',
    ]);
  });

  it('does not mutate the base env', () => {
    convexDevSpawnOptions(true, base);
    expect(base.TZ).toBe('Asia/Singapore');
  });
});

const recordedVersion = 'precompiled-2026-11-21-cf39368';
const staleVersion = 'precompiled-2026-07-21-82d5e9f';

const localConfig = (version: string) =>
  JSON.stringify({ ports: { cloud: 3210, site: 3211 }, backendVersion: version });

const envWithPin = (version: string) =>
  `CONVEX_DEPLOYMENT=local:local-acme-demo # team: acme, project: demo\nCONVEX_LOCAL_BACKEND_VERSION=${version}\n`;

function expectRecorded(resolution: BackendVersionResolution) {
  if (resolution.kind !== 'recorded') {
    throw new Error(`expected a recorded resolution, got ${resolution.kind}`);
  }
  return resolution;
}

/** Lines of the rewritten text that would be read as the pin. */
function pinLines(envFile: string): string[] {
  return envFile.split(/\r?\n/).filter((line) => line.startsWith('CONVEX_LOCAL_BACKEND_VERSION='));
}

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'convex-dev-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** The error a call rejected with, so its `cause` and message can be asserted. */
async function rejection(work: Promise<unknown>): Promise<Error> {
  const error = await work.catch((thrown: unknown) => thrown);
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  return error;
}

describe('resolveBackendVersion', () => {
  it('follows the recorded version, rewrites a stale pin in place, and pins both dev commands', () => {
    const resolution = expectRecorded(
      resolveBackendVersion({
        envFile: envWithPin(staleVersion),
        configText: localConfig(recordedVersion),
      })
    );

    expect(resolution.version).toBe(recordedVersion);
    expect(resolution.previousPin).toBe(staleVersion);
    expect(resolution.envFile).toBe(envWithPin(recordedVersion));
    expect(pinLines(resolution.envFile)).toEqual([
      `CONVEX_LOCAL_BACKEND_VERSION=${recordedVersion}`,
    ]);

    expect(buildConvexDevArgs(true, resolution.version, ['--once'])).toEqual([
      'pnpm',
      'exec',
      'convex',
      'dev',
      '--local-backend-version',
      recordedVersion,
      '--once',
    ]);
    expect(buildConvexDevArgs(true, resolution.version)).toEqual([
      'pnpm',
      'exec',
      'convex',
      'dev',
      '--local-backend-version',
      recordedVersion,
    ]);
  });

  it('records the recorded version when .env.local has no pin', () => {
    const envFile = 'CONVEX_DEPLOYMENT=local:local-acme-demo\n';
    const resolution = expectRecorded(
      resolveBackendVersion({ envFile, configText: localConfig(recordedVersion) })
    );

    expect(resolution.version).toBe(recordedVersion);
    expect(resolution.previousPin).toBeUndefined();
    expect(resolution.envFile).toBe(`${envFile}CONVEX_LOCAL_BACKEND_VERSION=${recordedVersion}\n`);
    expect(pinLines(resolution.envFile)).toHaveLength(1);
  });

  it('leaves a matching pin untouched so nothing is rewritten', () => {
    const envFile = envWithPin(recordedVersion);
    const resolution = expectRecorded(
      resolveBackendVersion({ envFile, configText: localConfig(recordedVersion) })
    );

    expect(resolution.version).toBe(recordedVersion);
    expect(resolution.envFile).toBe(envFile);
    expect(pinLines(resolution.envFile)).toHaveLength(1);
  });

  it('uses the pin when there is no config.json yet', () => {
    expect(
      resolveBackendVersion({ envFile: envWithPin(staleVersion), configText: undefined })
    ).toEqual({ kind: 'pinned', version: staleVersion });
  });

  it('reports unresolved when there is neither a config.json nor a pin', () => {
    expect(
      resolveBackendVersion({
        envFile: 'CONVEX_DEPLOYMENT=local:local-acme-demo\n',
        configText: undefined,
      })
    ).toEqual({ kind: 'unresolved' });
  });

  it('refuses a config.json without a string backendVersion, even when a pin exists', () => {
    const withoutVersion = [
      '{}',
      'null',
      '[]',
      '{"ports":{"cloud":3210}}',
      '{"backendVersion":42}',
      '{"backendVersion":""}',
    ];
    for (const configText of withoutVersion) {
      expect(resolveBackendVersion({ envFile: envWithPin(staleVersion), configText })).toEqual({
        kind: 'unreadable',
        reason: 'missing-backend-version',
      });
    }
  });

  it('keeps unrelated lines, comments, and a deploy key when it rewrites the pin', () => {
    const envFile = [
      '# Convex local deployment',
      'CONVEX_DEPLOYMENT=local:local-acme-demo # team: acme, project: demo',
      'CONVEX_DEPLOY_KEY=dev:fake-not-a-real-key',
      `CONVEX_LOCAL_BACKEND_VERSION=${staleVersion}`,
      'OTHER=1',
      '',
    ].join('\n');

    const resolution = expectRecorded(
      resolveBackendVersion({ envFile, configText: localConfig(recordedVersion) })
    );

    expect(resolution.envFile).toBe(
      [
        '# Convex local deployment',
        'CONVEX_DEPLOYMENT=local:local-acme-demo # team: acme, project: demo',
        'CONVEX_DEPLOY_KEY=dev:fake-not-a-real-key',
        `CONVEX_LOCAL_BACKEND_VERSION=${recordedVersion}`,
        'OTHER=1',
        '',
      ].join('\n')
    );
    expect((resolution.envFile.match(/^CONVEX_LOCAL_BACKEND_VERSION=/gm) ?? []).length).toBe(1);
  });

  it('collapses a stale duplicate pin even when the first one already matches', () => {
    const envFile = [
      'CONVEX_DEPLOYMENT=local:local-acme-demo',
      `CONVEX_LOCAL_BACKEND_VERSION=${recordedVersion}`,
      `CONVEX_LOCAL_BACKEND_VERSION=${staleVersion}`,
      '',
    ].join('\n');

    const resolution = expectRecorded(
      resolveBackendVersion({ envFile, configText: localConfig(recordedVersion) })
    );

    expect(resolution.version).toBe(recordedVersion);
    expect(resolution.previousPin).toBeUndefined();
    expect(resolution.envFile).not.toBe(envFile);
    expect(pinLines(resolution.envFile)).toEqual([
      `CONVEX_LOCAL_BACKEND_VERSION=${recordedVersion}`,
    ]);
  });

  it('refuses an unparseable config.json and keeps the parse error', () => {
    const resolution = resolveBackendVersion({
      envFile: envWithPin(staleVersion),
      configText: '{not json',
    });
    if (resolution.kind !== 'unreadable') throw new Error(`got ${resolution.kind}`);

    expect(resolution.reason).toBe('invalid-json');
    expect(resolution.cause).toBeInstanceOf(SyntaxError);
  });
});

describe('readBackendVersion', () => {
  it('writes the canonical pin in place and reports the change', async () => {
    const written: string[] = [];
    const logs: string[] = [];

    const version = await readBackendVersion({
      envFile: envWithPin(staleVersion),
      readConfigText: async () => localConfig(recordedVersion),
      writeEnvFile: async (text) => {
        written.push(text);
      },
      log: (message) => logs.push(message),
    });

    expect(version).toBe(recordedVersion);
    expect(written).toEqual([envWithPin(recordedVersion)]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(staleVersion);
    expect(logs[0]).toContain(recordedVersion);
  });

  it('does not write when the pin already matches', async () => {
    const written: string[] = [];

    const version = await readBackendVersion({
      envFile: envWithPin(recordedVersion),
      readConfigText: async () => localConfig(recordedVersion),
      writeEnvFile: async (text) => {
        written.push(text);
      },
      log: () => {},
    });

    expect(version).toBe(recordedVersion);
    expect(written).toEqual([]);
  });

  it('uses the pin when config.json does not exist', async () => {
    const written: string[] = [];

    const version = await readBackendVersion({
      envFile: envWithPin(staleVersion),
      readConfigText: async () => undefined,
      writeEnvFile: async (text) => {
        written.push(text);
      },
      log: () => {},
    });

    expect(version).toBe(staleVersion);
    expect(written).toEqual([]);
  });

  it('aborts when config.json does not exist and there is no pin', async () => {
    await expect(
      readBackendVersion({
        envFile: 'CONVEX_DEPLOYMENT=local:local-acme-demo\n',
        readConfigText: async () => undefined,
        writeEnvFile: async () => {},
        log: () => {},
      })
    ).rejects.toThrow(/Run Convex setup first/);
  });

  it('propagates a config.json read error with its cause instead of trusting the pin', async () => {
    const readError = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const written: string[] = [];

    const error = await rejection(
      readBackendVersion({
        envFile: envWithPin(staleVersion),
        readConfigText: async () => {
          throw readError;
        },
        writeEnvFile: async (text) => {
          written.push(text);
        },
        log: () => {},
      })
    );

    expect(error.message).toContain('Could not read');
    expect(error.message).toContain('(EACCES)');
    expect(error.cause).toBe(readError);
    expect(written).toEqual([]);
  });

  it('reports a pin write failure with its cause', async () => {
    const writeError = Object.assign(new Error('ENOSPC: no space left on device'), {
      code: 'ENOSPC',
    });

    const error = await rejection(
      readBackendVersion({
        envFile: envWithPin(staleVersion),
        readConfigText: async () => localConfig(recordedVersion),
        writeEnvFile: async () => {
          throw writeError;
        },
        log: () => {},
      })
    );

    expect(error.message).toContain('Could not update');
    expect(error.message).toContain('(ENOSPC)');
    expect(error.cause).toBe(writeError);
  });
});

describe('writeFileAtomically', () => {
  it('replaces the file, keeps its mode, and leaves no temp file behind', async () => {
    const dir = await tempDir();
    const envPath = join(dir, 'env.local');
    await writeFile(envPath, 'old\n', 'utf8');
    await chmod(envPath, 0o600);

    await writeFileAtomically(envPath, 'new\n');

    expect(await readFile(envPath, 'utf8')).toBe('new\n');
    expect((await stat(envPath)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['env.local']);
  });

  it('leaves the target untouched and removes its temp file when the rename fails', async () => {
    const dir = await tempDir();
    const target = join(dir, 'env.local');
    await mkdir(target);

    await expect(writeFileAtomically(target, 'new\n')).rejects.toThrow(/EISDIR/);

    expect(await readdir(dir)).toEqual(['env.local']);
    expect((await stat(target)).isDirectory()).toBe(true);
  });
});

type SpawnCall = { args: string[]; isLocalDeployment: boolean };

function fakeDeps(overrides: Partial<StartConvexDevDeps> = {}) {
  const spawnCalls: SpawnCall[] = [];
  const written: string[] = [];
  const migrations: ConvexTarget[] = [];
  const deps: StartConvexDevDeps = {
    env: {},
    extraArgs: [],
    readEnvFile: async () => envWithPin(staleVersion),
    readConfigText: async () => localConfig(recordedVersion),
    writeEnvFile: async (text) => {
      written.push(text);
    },
    spawn: (args, isLocalDeployment) => {
      spawnCalls.push({ args, isLocalDeployment });
      return { exited: Promise.resolve(0) };
    },
    runMigrations: (target) => {
      migrations.push(target);
    },
    log: () => {},
    warn: () => {},
    error: () => {},
    ...overrides,
  };
  return { deps, spawnCalls, written, migrations };
}

describe('startConvexDev', () => {
  it('rewrites the stale pin on disk and passes the recorded version to both dev commands', async () => {
    const dir = await tempDir();
    const envPath = join(dir, '.env.local');
    await writeFile(envPath, envWithPin(staleVersion), 'utf8');
    const spawnCalls: SpawnCall[] = [];
    const migrations: ConvexTarget[] = [];

    const exitCode = await startConvexDev({
      env: {},
      extraArgs: [],
      readEnvFile: () => readFile(envPath, 'utf8'),
      readConfigText: async () => localConfig(recordedVersion),
      writeEnvFile: (text) => writeFileAtomically(envPath, text),
      spawn: (args, isLocalDeployment) => {
        spawnCalls.push({ args, isLocalDeployment });
        return { exited: Promise.resolve(0) };
      },
      runMigrations: (target) => {
        migrations.push(target);
      },
      log: () => {},
      warn: () => {},
      error: () => {},
    });

    expect(exitCode).toBe(0);
    expect(await readFile(envPath, 'utf8')).toBe(envWithPin(recordedVersion));
    expect(spawnCalls).toEqual([
      {
        args: [
          'pnpm',
          'exec',
          'convex',
          'dev',
          '--local-backend-version',
          recordedVersion,
          '--once',
        ],
        isLocalDeployment: true,
      },
      {
        args: ['pnpm', 'exec', 'convex', 'dev', '--local-backend-version', recordedVersion],
        isLocalDeployment: true,
      },
    ]);
    expect(migrations).toHaveLength(1);
  });

  it('starts nothing when config.json cannot be read', async () => {
    const readError = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const { deps, spawnCalls, written } = fakeDeps({
      readConfigText: async () => {
        throw readError;
      },
    });

    const error = await rejection(startConvexDev(deps));

    expect(error.message).toContain('Could not read');
    expect(error.message).toContain('(EACCES)');
    expect(error.cause).toBe(readError);
    expect(spawnCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it('starts nothing and writes nothing when .env.local cannot be read', async () => {
    const readError = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const { deps, spawnCalls, written } = fakeDeps({
      readEnvFile: async () => {
        throw readError;
      },
    });

    const error = await rejection(startConvexDev(deps));

    expect(error.message).toContain('Could not read');
    expect(error.message).toContain('(EACCES)');
    expect(error.cause).toBe(readError);
    expect(spawnCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it('starts nothing when config.json records no backendVersion, even with a pin', async () => {
    const { deps, spawnCalls, written } = fakeDeps({
      readConfigText: async () => '{"ports":{"cloud":3210}}',
    });

    const error = await rejection(startConvexDev(deps));

    expect(error.message).toContain('No backendVersion is recorded');
    expect(spawnCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it('names a recovery command when config.json is not valid JSON', async () => {
    const { deps, spawnCalls } = fakeDeps({ readConfigText: async () => '{not json' });

    const error = await rejection(startConvexDev(deps));

    expect(error.message).toContain('pnpm setup');
    expect(error.cause).toBeInstanceOf(SyntaxError);
    expect(spawnCalls).toEqual([]);
  });

  it('asks for Convex setup when neither config.json nor a pin exists', async () => {
    const { deps, spawnCalls, written } = fakeDeps({
      readEnvFile: async () => 'CONVEX_DEPLOYMENT=local:local-acme-demo\n',
      readConfigText: async () => undefined,
    });

    await expect(startConvexDev(deps)).rejects.toThrow(/Run Convex setup first/);
    expect(spawnCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it('starts nothing when the pin cannot be written', async () => {
    const { deps, spawnCalls } = fakeDeps({
      writeEnvFile: async () => {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      },
    });

    await expect(startConvexDev(deps)).rejects.toThrow(
      /Could not update .*\.env\.local \(ENOSPC\)/
    );
    expect(spawnCalls).toEqual([]);
  });

  it('does not read or write the local backend version for a hosted deployment', async () => {
    let configReads = 0;
    const { deps, spawnCalls, written } = fakeDeps({
      readEnvFile: async () => 'CONVEX_DEPLOYMENT=dev:happy-animal-123\n',
      readConfigText: async () => {
        configReads += 1;
        return localConfig(recordedVersion);
      },
    });

    expect(await startConvexDev(deps)).toBe(0);
    expect(configReads).toBe(0);
    expect(written).toEqual([]);
    expect(spawnCalls.map((call) => call.args)).toEqual([
      ['pnpm', 'exec', 'convex', 'dev', '--once'],
      ['pnpm', 'exec', 'convex', 'dev'],
    ]);
  });

  it('refuses a prod: selector before reading the local config', async () => {
    let configReads = 0;
    const errors: string[] = [];
    const { deps, spawnCalls } = fakeDeps({
      readEnvFile: async () => 'CONVEX_DEPLOYMENT=prod:happy-animal-123\n',
      readConfigText: async () => {
        configReads += 1;
        return localConfig(recordedVersion);
      },
      error: (message) => errors.push(message),
    });

    expect(await startConvexDev(deps)).toBe(1);
    expect(spawnCalls).toEqual([]);
    expect(configReads).toBe(0);
    expect(errors[0]).toContain('Refusing to start Convex dev');
  });

  it('returns the watcher exit code', async () => {
    let spawns = 0;
    const { deps } = fakeDeps({
      spawn: () => {
        spawns += 1;
        return { exited: Promise.resolve(spawns === 1 ? 0 : 7) };
      },
    });

    expect(await startConvexDev(deps)).toBe(7);
  });

  it('skips migrations and the push when SKIP_DEV_MIGRATIONS=1', async () => {
    const { deps, spawnCalls, migrations } = fakeDeps({ env: { SKIP_DEV_MIGRATIONS: '1' } });

    expect(await startConvexDev(deps)).toBe(0);
    expect(spawnCalls.map((call) => call.args)).toEqual([
      ['pnpm', 'exec', 'convex', 'dev', '--local-backend-version', recordedVersion],
    ]);
    expect(migrations).toEqual([]);
  });
});
