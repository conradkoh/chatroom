import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FILE_MODE,
  ensureFleetDir,
  fleetDir,
  fleetsRoot,
  isWorkspaceKeyForChatroom,
  legacyFleetDir,
  logPath,
  pidPath,
  socketPath,
  statePath,
  workspaceDirForChatroom,
  workspacesDir,
} from './paths.js';
import { convexUrlScopeHash } from '../../infrastructure/convex/url-scope.js';

const SCOPE = 'https://chatroom-cloud.duskfare.com';

describe('workspace host paths', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-paths-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('keeps every path under the scoped host directory', () => {
    const root = join(home, '.chatroom', 'fleets', convexUrlScopeHash(SCOPE));
    expect(fleetsRoot(home)).toBe(join(home, '.chatroom', 'fleets'));
    expect(fleetDir(home, SCOPE)).toBe(root);
    expect(socketPath(home, SCOPE)).toBe(join(root, 'fleet.sock'));
    expect(statePath(home, SCOPE)).toBe(join(root, 'state.json'));
    expect(pidPath(home, SCOPE)).toBe(join(root, 'fleet.pid'));
    expect(logPath(home, SCOPE)).toBe(join(root, 'fleet.log'));
    expect(workspacesDir(home, SCOPE)).toBe(join(root, 'workspaces'));
    expect(workspaceDirForChatroom('abc', home, SCOPE)).toBe(join(root, 'workspaces', 'abc'));
    expect(FILE_MODE).toBe(0o600);
  });

  it('gives two Convex URLs two roots', () => {
    const cloud = 'https://chatroom-cloud.duskfare.com';
    const local = 'http://127.0.0.1:3210';

    expect(fleetDir(home, cloud)).not.toBe(fleetDir(home, local));
    expect(statePath(home, local)).not.toBe(statePath(home, cloud));
    expect(pidPath(home, local)).not.toBe(pidPath(home, cloud));
    expect(workspacesDir(home, local)).not.toBe(workspacesDir(home, cloud));
  });

  it('keeps the legacy root outside every scoped root', () => {
    expect(legacyFleetDir(home)).toBe(join(home, '.chatroom', 'fleet'));
    expect(legacyFleetDir(home)).not.toBe(fleetDir(home, SCOPE));
    expect(fleetDir(home, SCOPE).startsWith(`${legacyFleetDir(home)}/`)).toBe(false);
  });

  it('rejects a workspace key that could escape the workspaces directory', () => {
    expect(() => workspaceDirForChatroom('../escape', home, SCOPE)).toThrow(
      'Invalid workspace key'
    );
  });

  it('matches only folder names that belong to the chatroom id', () => {
    expect(isWorkspaceKeyForChatroom('abc', 'abc')).toBe(true);
    expect(isWorkspaceKeyForChatroom('my-app-abc', 'abc')).toBe(true);
    expect(isWorkspaceKeyForChatroom('abc-other', 'abc')).toBe(false);
    expect(isWorkspaceKeyForChatroom('abcd', 'abc')).toBe(false);
  });

  it('creates owner-only scoped directories', async () => {
    await ensureFleetDir(home, SCOPE);
    expect((await stat(fleetsRoot(home))).mode & 0o777).toBe(0o700);
    expect((await stat(fleetDir(home, SCOPE))).mode & 0o777).toBe(0o700);
  });
});
