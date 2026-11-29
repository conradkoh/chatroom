import { describe, expect, it } from 'bun:test';

import {
  buildConvexDevArgs,
  convexDevSpawnOptions,
  resolveBackendVersion,
  type BackendVersionResolution,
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

  it('reports unresolved when config.json has no backendVersion and there is no pin', () => {
    expect(resolveBackendVersion({ envFile: '', configText: '{"ports":{"cloud":3210}}' })).toEqual({
      kind: 'unresolved',
    });
  });

  it('falls back to the pin when config.json has no backendVersion', () => {
    expect(resolveBackendVersion({ envFile: envWithPin(staleVersion), configText: '{}' })).toEqual({
      kind: 'pinned',
      version: staleVersion,
    });
  });

  it('refuses an unparseable config.json instead of trusting the pin', () => {
    expect(
      resolveBackendVersion({ envFile: envWithPin(staleVersion), configText: '{not json' })
    ).toEqual({ kind: 'unreadable' });
  });
});
