import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AUTH_CREDENTIAL_MOUNT_PATH,
  CREDENTIAL_MOUNT_PATH,
  GITHUB_TOKEN_MOUNT_PATH,
  WORKSPACE_MOUNT_PATH,
  authCredentialPath,
  credentialPath,
  credentialsDir,
  ensureFleetDir,
  fleetDir,
  githubTokenPath,
  logPath,
  outboxDir,
  outboxPath,
  pidPath,
  socketPath,
  statePath,
  workspaceDirForChatroom,
  workspacesDir,
} from './paths.js';

describe('fleet paths', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-paths-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('keeps every path under the fleet directory', () => {
    const root = join(home, '.chatroom', 'fleet');
    expect(fleetDir(home)).toBe(root);
    expect(socketPath(home)).toBe(join(root, 'fleet.sock'));
    expect(statePath(home)).toBe(join(root, 'state.json'));
    expect(pidPath(home)).toBe(join(root, 'fleet.pid'));
    expect(logPath(home)).toBe(join(root, 'fleet.log'));
    expect(credentialsDir(home)).toBe(join(root, 'credentials'));
    expect(credentialPath('abc', home)).toBe(join(root, 'credentials', 'abc.token'));
    expect(authCredentialPath('abc', home)).toBe(join(root, 'credentials', 'abc.auth-token'));
    expect(githubTokenPath('abc', home)).toBe(join(root, 'credentials', 'abc.github-token'));
    expect(outboxDir(home)).toBe(join(root, 'outbox'));
    expect(outboxPath('abc', home)).toBe(join(root, 'outbox', 'abc.json'));
    expect(workspacesDir(home)).toBe(join(root, 'workspaces'));
    expect(workspaceDirForChatroom('abc', home)).toBe(join(root, 'workspaces', 'abc'));
  });

  it('uses a file mount target inside the container', () => {
    expect(CREDENTIAL_MOUNT_PATH).toBe('/run/chatroom/fleet/credential');
    expect(AUTH_CREDENTIAL_MOUNT_PATH).toBe('/run/chatroom/fleet/auth-token');
    expect(GITHUB_TOKEN_MOUNT_PATH).toBe('/run/chatroom/fleet/github-token');
    expect(WORKSPACE_MOUNT_PATH).toBe('/workspace');
  });

  it('creates owner-only directories', async () => {
    await ensureFleetDir(home);
    expect((await stat(fleetDir(home))).mode & 0o777).toBe(0o700);
    expect((await stat(credentialsDir(home))).mode & 0o777).toBe(0o700);
  });
});
