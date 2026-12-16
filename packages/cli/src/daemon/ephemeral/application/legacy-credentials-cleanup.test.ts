import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cleanupLegacyEphemeralCredentials } from './legacy-credentials-cleanup.js';

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe('cleanupLegacyEphemeralCredentials', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'legacy-credentials-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('cleans every scoped fleet credentials directory and keeps other scope data', async () => {
    const chatroomRoot = join(home, '.chatroom');
    const firstScope = join(chatroomRoot, 'fleets', 'hash-one');
    const firstCredentials = join(firstScope, 'credentials');
    await mkdir(firstCredentials, { recursive: true });
    await writeFile(join(firstCredentials, 'probe.token'), 'probe-value');
    await writeFile(join(firstCredentials, 'machine.auth-token'), 'auth-value');
    await writeFile(join(firstCredentials, 'host.github-token'), 'github-value');
    await writeFile(join(firstScope, 'state.json'), '{"version":"2","hostId":"host-1"}');
    await mkdir(join(firstScope, 'workspaces', 'chat-1'), { recursive: true });
    await writeFile(join(firstScope, 'workspaces', 'chat-1', 'app.txt'), 'keep');
    await mkdir(join(firstScope, 'outbox'), { recursive: true });
    await writeFile(join(firstScope, 'outbox', 'pending.json'), '{}');
    await writeFile(join(firstScope, 'fleet.log'), 'log line');

    const secondScope = join(chatroomRoot, 'fleets', 'hash-two');
    const secondCredentials = join(secondScope, 'credentials');
    await mkdir(secondCredentials, { recursive: true });
    await writeFile(join(secondCredentials, 'other.auth-token'), 'auth-value');

    const warnings: string[] = [];
    const result = await cleanupLegacyEphemeralCredentials({
      homeDir: home,
      warn: (message) => warnings.push(message),
    });

    expect(result.warnings).toEqual([]);
    expect(warnings).toEqual([]);
    expect(result.removedDirectories).toHaveLength(2);
    expect([...result.removedDirectories].sort()).toEqual(
      [firstCredentials, secondCredentials].sort()
    );
    expect(result.removedFiles).toHaveLength(4);
    expect(await exists(firstCredentials)).toBe(false);
    expect(await exists(secondCredentials)).toBe(false);

    expect(await readFile(join(firstScope, 'state.json'), 'utf8')).toBe(
      '{"version":"2","hostId":"host-1"}'
    );
    expect(await readFile(join(firstScope, 'workspaces', 'chat-1', 'app.txt'), 'utf8')).toBe(
      'keep'
    );
    expect(await readFile(join(firstScope, 'outbox', 'pending.json'), 'utf8')).toBe('{}');
    expect(await readFile(join(firstScope, 'fleet.log'), 'utf8')).toBe('log line');
  });

  it('cleans the legacy root and every retired root and leaves other chatroom data alone', async () => {
    const chatroomRoot = join(home, '.chatroom');
    const legacyRoot = join(chatroomRoot, 'fleet');
    const legacyCredentials = join(legacyRoot, 'credentials');
    await mkdir(legacyCredentials, { recursive: true });
    await writeFile(join(legacyCredentials, 'old.token'), 'legacy');
    await writeFile(join(legacyRoot, 'state.json'), '{"version":"1","fleetId":"old"}');
    await mkdir(join(legacyRoot, 'outbox'), { recursive: true });
    await writeFile(join(legacyRoot, 'outbox', 'pending.json'), '{}');

    const firstRetired = join(chatroomRoot, 'fleet-retired-20260101-120000');
    await mkdir(join(firstRetired, 'credentials'), { recursive: true });
    await writeFile(join(firstRetired, 'credentials', 'old.auth-token'), 'retired');
    await mkdir(join(firstRetired, 'workspaces', 'chat-2'), { recursive: true });
    await writeFile(join(firstRetired, 'workspaces', 'chat-2', 'keep.txt'), 'keep');
    await writeFile(join(firstRetired, 'state.json'), '{"version":"1","fleetId":"retired"}');

    const secondRetired = join(chatroomRoot, 'fleet-retired-20260202-120000');
    await mkdir(join(secondRetired, 'credentials'), { recursive: true });
    await writeFile(join(secondRetired, 'credentials', 'old.github-token'), 'retired');

    const unrelatedCredential = join(chatroomRoot, 'daemon', 'machine-1', 'ai-gateway.token');
    await mkdir(join(chatroomRoot, 'daemon', 'machine-1'), { recursive: true });
    await writeFile(unrelatedCredential, 'current-feature');
    const nonFleetCredentials = join(chatroomRoot, 'other', 'credentials', 'keep.token');
    await mkdir(join(chatroomRoot, 'other', 'credentials'), { recursive: true });
    await writeFile(nonFleetCredentials, 'unrelated');

    const result = await cleanupLegacyEphemeralCredentials({ homeDir: home });

    expect(result.warnings).toEqual([]);
    expect(await exists(legacyCredentials)).toBe(false);
    expect(await exists(join(firstRetired, 'credentials'))).toBe(false);
    expect(await exists(join(secondRetired, 'credentials'))).toBe(false);

    expect(await readFile(join(legacyRoot, 'state.json'), 'utf8')).toBe(
      '{"version":"1","fleetId":"old"}'
    );
    expect(await readFile(join(legacyRoot, 'outbox', 'pending.json'), 'utf8')).toBe('{}');
    expect(await readFile(join(firstRetired, 'workspaces', 'chat-2', 'keep.txt'), 'utf8')).toBe(
      'keep'
    );
    expect(await readFile(join(firstRetired, 'state.json'), 'utf8')).toBe(
      '{"version":"1","fleetId":"retired"}'
    );
    expect(await readFile(unrelatedCredential, 'utf8')).toBe('current-feature');
    expect(await readFile(nonFleetCredentials, 'utf8')).toBe('unrelated');
  });

  it('keeps unrelated files inside a credentials directory and removes the directory when it empties', async () => {
    const credentials = join(home, '.chatroom', 'fleets', 'hash-one', 'credentials');
    await mkdir(join(credentials, 'notes'), { recursive: true });
    await writeFile(join(credentials, 'machine.token'), 'token');
    await writeFile(join(credentials, 'notes.txt'), 'keep');
    await writeFile(join(credentials, 'notes', 'keep.md'), 'keep');

    const result = await cleanupLegacyEphemeralCredentials({ homeDir: home });

    expect(result.warnings).toEqual([]);
    expect(await exists(join(credentials, 'machine.token'))).toBe(false);
    expect(await exists(credentials)).toBe(true);
    expect(result.removedDirectories).toEqual([]);
    expect(await readFile(join(credentials, 'notes.txt'), 'utf8')).toBe('keep');
    expect(await readFile(join(credentials, 'notes', 'keep.md'), 'utf8')).toBe('keep');
  });

  it('treats missing roots as a no-op and creates nothing', async () => {
    const warnings: string[] = [];
    const result = await cleanupLegacyEphemeralCredentials({
      homeDir: home,
      warn: (message) => warnings.push(message),
    });

    expect(result).toEqual({ removedFiles: [], removedDirectories: [], warnings: [] });
    expect(warnings).toEqual([]);
    expect(await exists(join(home, '.chatroom'))).toBe(false);
  });

  it('is idempotent on a second run', async () => {
    const credentials = join(home, '.chatroom', 'fleets', 'hash-one', 'credentials');
    await mkdir(credentials, { recursive: true });
    await writeFile(join(credentials, 'machine.auth-token'), 'auth');

    const first = await cleanupLegacyEphemeralCredentials({ homeDir: home });
    const second = await cleanupLegacyEphemeralCredentials({ homeDir: home });

    expect(first.removedFiles).toHaveLength(1);
    expect(first.warnings).toEqual([]);
    expect(second).toEqual({ removedFiles: [], removedDirectories: [], warnings: [] });
  });

  it('skips a symlinked credentials directory and leaves its target untouched', async () => {
    const target = join(home, 'unrelated-data');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'machine.token'), 'unrelated-token');
    const scope = join(home, '.chatroom', 'fleets', 'hash-one');
    await mkdir(scope, { recursive: true });
    const link = join(scope, 'credentials');
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');

    const result = await cleanupLegacyEphemeralCredentials({ homeDir: home });

    expect(result).toEqual({ removedFiles: [], removedDirectories: [], warnings: [] });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(target, 'machine.token'), 'utf8')).toBe('unrelated-token');
  });

  it('removes a credential-named symlink as a link and keeps its target', async () => {
    const target = join(home, 'shared-token.txt');
    await writeFile(target, 'target-value');
    const credentials = join(home, '.chatroom', 'fleets', 'hash-one', 'credentials');
    await mkdir(credentials, { recursive: true });
    const link = join(credentials, 'machine.token');
    await symlink(target, link);

    const result = await cleanupLegacyEphemeralCredentials({ homeDir: home });

    expect(result.warnings).toEqual([]);
    expect(result.removedFiles).toEqual([link]);
    expect(result.removedDirectories).toEqual([credentials]);
    expect(await exists(link)).toBe(false);
    expect(await readFile(target, 'utf8')).toBe('target-value');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'warns when reading a credentials directory fails and still cleans other roots',
    async () => {
      const chatroomRoot = join(home, '.chatroom');
      const blockedCredentials = join(chatroomRoot, 'fleets', 'hash-blocked', 'credentials');
      await mkdir(blockedCredentials, { recursive: true });
      await writeFile(join(blockedCredentials, 'blocked.token'), 'blocked');

      const legacyCredentials = join(chatroomRoot, 'fleet', 'credentials');
      await mkdir(legacyCredentials, { recursive: true });
      await writeFile(join(legacyCredentials, 'old.token'), 'legacy');

      const warnings: string[] = [];
      const result = await (async () => {
        await chmod(blockedCredentials, 0o000);
        try {
          return await cleanupLegacyEphemeralCredentials({
            homeDir: home,
            warn: (message) => warnings.push(message),
          });
        } finally {
          await chmod(blockedCredentials, 0o755);
        }
      })();

      expect(result.warnings.length).toBe(1);
      expect(warnings).toEqual(result.warnings);
      expect(result.warnings[0]).toContain(blockedCredentials);
      expect(await exists(join(blockedCredentials, 'blocked.token'))).toBe(true);
      expect(await exists(join(legacyCredentials, 'old.token'))).toBe(false);
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'warns when deleting a credential file fails and still cleans other roots',
    async () => {
      const chatroomRoot = join(home, '.chatroom');
      const blockedCredentials = join(chatroomRoot, 'fleets', 'hash-blocked', 'credentials');
      await mkdir(blockedCredentials, { recursive: true });
      const blockedFile = join(blockedCredentials, 'blocked.token');
      await writeFile(blockedFile, 'blocked');

      const legacyCredentials = join(chatroomRoot, 'fleet', 'credentials');
      await mkdir(legacyCredentials, { recursive: true });
      await writeFile(join(legacyCredentials, 'old.token'), 'legacy');

      const warnings: string[] = [];
      const result = await (async () => {
        await chmod(blockedCredentials, 0o500);
        try {
          return await cleanupLegacyEphemeralCredentials({
            homeDir: home,
            warn: (message) => warnings.push(message),
          });
        } finally {
          await chmod(blockedCredentials, 0o755);
        }
      })();

      expect(result.warnings.length).toBe(1);
      expect(warnings).toEqual(result.warnings);
      expect(result.warnings[0]).toContain(blockedFile);
      expect(await exists(blockedFile)).toBe(true);
      expect(await exists(join(legacyCredentials, 'old.token'))).toBe(false);
    }
  );

  it('warns on a filesystem error and continues with the other roots', async () => {
    const chatroomRoot = join(home, '.chatroom');
    await mkdir(chatroomRoot, { recursive: true });
    await writeFile(join(chatroomRoot, 'fleets'), 'not a directory');
    const legacyCredentials = join(chatroomRoot, 'fleet', 'credentials');
    await mkdir(legacyCredentials, { recursive: true });
    await writeFile(join(legacyCredentials, 'old.token'), 'legacy');

    const warnings: string[] = [];
    const result = await cleanupLegacyEphemeralCredentials({
      homeDir: home,
      warn: (message) => warnings.push(message),
    });

    expect(result.warnings.length).toBe(1);
    expect(warnings).toEqual(result.warnings);
    expect(result.warnings[0]).toContain(join(chatroomRoot, 'fleets'));
    expect(await exists(join(legacyCredentials, 'old.token'))).toBe(false);
  });
});
