import { describe, expect, it } from 'bun:test';

import { backendEnvPath, type ConvexTarget } from './convex-target';
import { convexRunEnv, describeMigrationError, resolveMigrationTarget } from './migrate-lib';

describe('describeMigrationError', () => {
  it('prefers the trimmed stderr of a failed convex run', () => {
    expect(describeMigrationError({ stderr: Buffer.from('migrations:x failed: boom\n') })).toBe(
      'migrations:x failed: boom'
    );
  });

  it('falls back to the error message, then to the string form', () => {
    expect(describeMigrationError(new Error('plain'))).toBe('plain');
    expect(describeMigrationError('text')).toBe('text');
  });

  it('treats an undefined stderr as absent and keeps the error message', () => {
    expect(
      describeMigrationError(
        Object.assign(new Error('connect ECONNREFUSED'), { stderr: undefined })
      )
    ).toBe('connect ECONNREFUSED');
  });
});

describe('convexRunEnv', () => {
  const env = { TZ: 'Asia/Singapore', PATH: '/bin' };

  it('removes TZ for a local development deployment', () => {
    const local: ConvexTarget = {
      kind: 'local',
      deployment: 'local:local-acme-demo-2',
      url: 'http://127.0.0.1:3210',
    };
    expect(convexRunEnv(local, env)).toEqual({ PATH: '/bin' });
  });

  it('keeps TZ for a hosted development deployment', () => {
    const hosted: ConvexTarget = {
      kind: 'hosted-dev',
      deployment: 'dev:happy-animal-123',
      url: 'https://happy-animal-123.convex.cloud',
    };
    expect(convexRunEnv(hosted, env)).toEqual(env);
  });

  it('keeps TZ for production', () => {
    expect(convexRunEnv({ kind: 'production' }, env)).toEqual(env);
  });

  it('does not mutate the base env', () => {
    convexRunEnv({ kind: 'local', deployment: 'local:x' }, env);
    expect(env.TZ).toBe('Asia/Singapore');
  });
});

describe('resolveMigrationTarget', () => {
  it('does not read .env.local when a deploy key selects production', async () => {
    let reads = 0;

    const target = await resolveMigrationTarget({
      env: { CONVEX_DEPLOY_KEY: 'secret-key' },
      readEnvFile: async () => {
        reads += 1;
        return 'CONVEX_DEPLOYMENT=dev:happy-animal-123\n';
      },
    });

    expect(target).toEqual({ kind: 'production' });
    expect(reads).toBe(0);
  });

  it('reports an unreadable .env.local with an actionable message and its cause', async () => {
    const readError = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });

    const error = await resolveMigrationTarget({
      env: {},
      readEnvFile: async () => {
        throw readError;
      },
    }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain(backendEnvPath);
    expect(message).toContain('(EACCES)');
    expect(message).toContain('permissions');
    expect(message).toContain('pnpm migrate');
    expect((error as Error).cause).toBe(readError);
  });

  it('reads .env.local for a development target when no deploy key is set', async () => {
    const target = await resolveMigrationTarget({
      env: {},
      readEnvFile: async () => 'CONVEX_DEPLOYMENT=local:local-acme-demo\n',
    });

    expect(target).toEqual({ kind: 'local', deployment: 'local:local-acme-demo' });
  });

  it('still refuses a deploy key found only in .env.local', async () => {
    const target = await resolveMigrationTarget({
      env: {},
      readEnvFile: async () => 'CONVEX_DEPLOY_KEY=file-key\n',
    });

    expect(target).toEqual({ kind: 'deploy-key-in-file' });
  });
});
