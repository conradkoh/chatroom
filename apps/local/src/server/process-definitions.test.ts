import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect } from 'vitest';

import { buildProcessDefinitions } from './process-definitions.js';

function writeLocalConvexConfig(repoRoot: string, config: object, subpath = 'default') {
  const configDir = join(repoRoot, 'services/backend/.convex/local', subpath);
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'config.json'), JSON.stringify(config));
}

describe('buildProcessDefinitions', () => {
  it('uses the backend dev entry point for local backend mode', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
    writeLocalConvexConfig(repoRoot, {
      deploymentName: 'local-conradkoh-chatroom_a8c82',
      ports: { cloud: 3210, site: 3211 },
    });

    const defs = buildProcessDefinitions(repoRoot, {
      webappPort: 3000,
      convexBackendMode: 'local',
      convexPort: 3210,
      convexUrl: 'https://ignored.convex.cloud',
    });

    const convex = defs.find((def) => def.id === 'convex');
    expect(convex?.args).toEqual(['run', 'dev']);
    expect(convex?.cwd).toBe(join(repoRoot, 'services/backend'));

    const webapp = defs.find((def) => def.id === 'webapp');
    expect(webapp?.name).toBe('Webapp (production build)');
    expect(webapp?.args[1]).toContain('turbo run build --filter=@workspace/webapp');
    expect(webapp?.args[1]).toContain('pnpm start');
    expect(webapp?.args[1]).toContain('Starting Next.js production server');
    expect(webapp?.args[1]).toContain('NEXT_PUBLIC_CONVEX_URL=');
    expect(webapp?.args[1]).toContain('NEXT_PUBLIC_LOCAL_MANAGER_PORT=');
    expect(webapp?.args[1]).not.toContain('pnpm --filter @workspace/webapp dev');
    expect(webapp?.env.NODE_ENV).toBe('production');
    expect(webapp?.env.NEXT_PUBLIC_LOCAL_MANAGER_PORT).toBe('3847');

    const envFile = join(repoRoot, 'services/backend/.convex/local-dev.env');
    const envContents = readFileSync(envFile, 'utf8');
    expect(envContents).toContain('CONVEX_DEPLOYMENT=local:local-conradkoh-chatroom_a8c82');
    expect(envContents).toContain('VITE_CONVEX_URL=http://127.0.0.1:3210');
    expect(envContents).not.toContain('wonderful-raven-192');
  });

  it('prefers newest backup config when multiple backups exist', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
    writeLocalConvexConfig(
      repoRoot,
      { deploymentName: 'older-backup', ports: { cloud: 3210, site: 3211 } },
      '../local-backup-20260722-100000/default'
    );
    writeLocalConvexConfig(
      repoRoot,
      { deploymentName: 'newer-backup', ports: { cloud: 3210, site: 3211 } },
      '../local-backup-20260722-110000/default'
    );

    buildProcessDefinitions(repoRoot, {
      webappPort: 3000,
      convexBackendMode: 'local',
      convexPort: 3210,
      convexUrl: 'https://ignored.convex.cloud',
    });

    const envContents = readFileSync(
      join(repoRoot, 'services/backend/.convex/local-dev.env'),
      'utf8'
    );
    expect(envContents).toContain('CONVEX_DEPLOYMENT=local:newer-backup');
  });

  it('resolves deployment from backup config when active state is missing', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
    writeLocalConvexConfig(
      repoRoot,
      {
        deploymentName: 'local-from-backup',
        ports: { cloud: 3210, site: 3211 },
      },
      '../local-backup-20260722-110354/default'
    );

    const defs = buildProcessDefinitions(repoRoot, {
      webappPort: 3000,
      convexBackendMode: 'local',
      convexPort: 3210,
      convexUrl: 'https://ignored.convex.cloud',
    });

    const envFile = join(repoRoot, 'services/backend/.convex/local-dev.env');
    const envContents = readFileSync(envFile, 'utf8');
    expect(envContents).toContain('CONVEX_DEPLOYMENT=local:local-from-backup');
    expect(defs.find((def) => def.id === 'convex')?.args).toEqual(['run', 'dev']);
  });

  it('passes hosted convex URL through for hosted backend mode', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
    const hostedUrl = 'https://wonderful-raven-192.convex.cloud';

    const defs = buildProcessDefinitions(repoRoot, {
      webappPort: 6249,
      convexBackendMode: 'hosted',
      convexPort: 3210,
      convexUrl: hostedUrl,
    });

    const convex = defs.find((def) => def.id === 'convex');
    expect(convex).toBeDefined();
    expect(convex?.command).toBe('pnpm');
    expect(convex?.args).toEqual(['--filter', '@workspace/backend', 'dev']);
    expect(convex?.cwd).toBe(repoRoot);
    expect(convex?.args).not.toContain('--env-file');

    expect(existsSync(join(repoRoot, 'services/backend/.convex/local-dev.env'))).toBe(false);

    expect(defs.find((def) => def.id === 'webapp')?.env.NEXT_PUBLIC_CONVEX_URL).toBe(hostedUrl);
    expect(defs.find((def) => def.id === 'webapp')?.env.NEXT_PUBLIC_LOCAL_MANAGER_PORT).toBe(
      '3847'
    );
    expect(defs.find((def) => def.id === 'daemon')?.env.CHATROOM_CONVEX_URL).toBe(hostedUrl);
    expect(defs.find((def) => def.id === 'daemon')?.env.CHATROOM_REPO_ROOT).toBe(repoRoot);
    expect(defs.find((def) => def.id === 'daemon')?.args[1]).toContain(
      'turbo run build --filter=chatroom-cli --cache=local:r,remote:r'
    );
    expect(defs.find((def) => def.id === 'daemon')?.args[1]).toContain(
      'chatroom machine daemon stop'
    );
  });

  it('adds --owner-user-id when CHATROOM_OWNER_USER_ID is valid', () => {
    const previous = process.env.CHATROOM_OWNER_USER_ID;
    process.env.CHATROOM_OWNER_USER_ID = 'user123';
    try {
      const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
      const defs = buildProcessDefinitions(repoRoot, {
        webappPort: 6249,
        convexBackendMode: 'hosted',
        convexPort: 3210,
        convexUrl: 'https://example.convex.cloud',
      });
      expect(defs.find((def) => def.id === 'daemon')?.args[1]).toContain(
        'chatroom machine daemon start --owner-user-id user123'
      );
    } finally {
      if (previous === undefined) delete process.env.CHATROOM_OWNER_USER_ID;
      else process.env.CHATROOM_OWNER_USER_ID = previous;
    }
  });

  it('omits --owner-user-id when CHATROOM_OWNER_USER_ID is absent or invalid', () => {
    const previous = process.env.CHATROOM_OWNER_USER_ID;
    try {
      for (const value of [undefined, 'bad-id!', 'has space']) {
        if (value === undefined) delete process.env.CHATROOM_OWNER_USER_ID;
        else process.env.CHATROOM_OWNER_USER_ID = value;
        const repoRoot = mkdtempSync(join(tmpdir(), 'chatroom-local-'));
        const defs = buildProcessDefinitions(repoRoot, {
          webappPort: 6249,
          convexBackendMode: 'hosted',
          convexPort: 3210,
          convexUrl: 'https://example.convex.cloud',
        });
        expect(defs.find((def) => def.id === 'daemon')?.args[1]).toContain(
          'chatroom machine daemon start'
        );
        expect(defs.find((def) => def.id === 'daemon')?.args[1]).not.toContain('--owner-user-id');
      }
    } finally {
      if (previous === undefined) delete process.env.CHATROOM_OWNER_USER_ID;
      else process.env.CHATROOM_OWNER_USER_ID = previous;
    }
  });
});
