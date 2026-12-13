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
  fleetsRoot,
  githubTokenPath,
  legacyFleetDir,
  logPath,
  outboxDir,
  outboxPath,
  pidPath,
  socketPath,
  statePath,
  workspaceDirForChatroom,
  workspacesDir,
} from './paths.js';
import { convexUrlScopeHash } from '../../infrastructure/convex/url-scope.js';

const SCOPE = 'https://chatroom-cloud.duskfare.com';

describe('fleet paths', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-paths-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('keeps every path under the scoped fleet directory', () => {
    const root = join(home, '.chatroom', 'fleets', convexUrlScopeHash(SCOPE));
    expect(fleetsRoot(home)).toBe(join(home, '.chatroom', 'fleets'));
    expect(fleetDir(home, SCOPE)).toBe(root);
    expect(socketPath(home, SCOPE)).toBe(join(root, 'fleet.sock'));
    expect(statePath(home, SCOPE)).toBe(join(root, 'state.json'));
    expect(pidPath(home, SCOPE)).toBe(join(root, 'fleet.pid'));
    expect(logPath(home, SCOPE)).toBe(join(root, 'fleet.log'));
    expect(credentialsDir(home, SCOPE)).toBe(join(root, 'credentials'));
    expect(credentialPath('abc', home, SCOPE)).toBe(join(root, 'credentials', 'abc.token'));
    expect(authCredentialPath('abc', home, SCOPE)).toBe(
      join(root, 'credentials', 'abc.auth-token')
    );
    expect(githubTokenPath('abc', home, SCOPE)).toBe(join(root, 'credentials', 'abc.github-token'));
    expect(outboxDir(home, SCOPE)).toBe(join(root, 'outbox'));
    expect(outboxPath('abc', home, SCOPE)).toBe(join(root, 'outbox', 'abc.json'));
    expect(workspacesDir(home, SCOPE)).toBe(join(root, 'workspaces'));
    expect(workspaceDirForChatroom('abc', home, SCOPE)).toBe(join(root, 'workspaces', 'abc'));
  });

  it('gives two Convex URLs two roots and two sockets', () => {
    const cloud = 'https://chatroom-cloud.duskfare.com';
    const local = 'http://127.0.0.1:3210';

    expect(fleetDir(home, cloud)).toBe(
      join(home, '.chatroom', 'fleets', convexUrlScopeHash(cloud))
    );
    expect(fleetDir(home, local)).not.toBe(fleetDir(home, cloud));
    expect(socketPath(home, local)).not.toBe(socketPath(home, cloud));
    expect(statePath(home, local)).not.toBe(statePath(home, cloud));
    expect(pidPath(home, local)).not.toBe(pidPath(home, cloud));
    expect(logPath(home, local)).not.toBe(logPath(home, cloud));
    expect(credentialsDir(home, local)).not.toBe(credentialsDir(home, cloud));
    expect(outboxDir(home, local)).not.toBe(outboxDir(home, cloud));
    expect(workspacesDir(home, local)).not.toBe(workspacesDir(home, cloud));
  });

  it('keeps the legacy root outside every scoped root', () => {
    expect(legacyFleetDir(home)).toBe(join(home, '.chatroom', 'fleet'));
    expect(legacyFleetDir(home)).not.toBe(fleetDir(home, SCOPE));
    expect(fleetDir(home, SCOPE).startsWith(`${legacyFleetDir(home)}/`)).toBe(false);
  });

  it('uses a file mount target inside the container', () => {
    expect(CREDENTIAL_MOUNT_PATH).toBe('/run/chatroom/fleet/credential');
    expect(AUTH_CREDENTIAL_MOUNT_PATH).toBe('/run/chatroom/fleet/auth-token');
    expect(GITHUB_TOKEN_MOUNT_PATH).toBe('/run/chatroom/fleet/github-token');
    expect(WORKSPACE_MOUNT_PATH).toBe('/workspace');
  });

  it('creates owner-only scoped directories', async () => {
    await ensureFleetDir(home, SCOPE);
    expect((await stat(fleetsRoot(home))).mode & 0o777).toBe(0o700);
    expect((await stat(fleetDir(home, SCOPE))).mode & 0o777).toBe(0o700);
    expect((await stat(credentialsDir(home, SCOPE))).mode & 0o777).toBe(0o700);
  });
});
