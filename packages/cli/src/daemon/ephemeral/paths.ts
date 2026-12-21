/**
 * Workspace-host paths.
 *
 * The root stays `~/.chatroom/fleets/<urlHash>` so existing copied workspaces at
 * `workspaces/<chatroomId>` and new prefixed copies remain discoverable and
 * cleanable after the Docker fleet retirement. One scope exists per `(home dir,
 * Convex URL)` pair. The legacy `~/.chatroom/fleet` root is kept only for path
 * compatibility.
 */

import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

import { convexUrlScopeHash } from '../../infrastructure/convex/url-scope.js';

/** Owner-only directory mode for the scope directory and its children. */
const FLEET_DIR_MODE = 0o700;
/** Owner-only file mode for the state, PID and log files. */
export const FILE_MODE = 0o600;
/** Longest project-name prefix kept in a workspace folder key. */
const MAX_PROJECT_KEY_LENGTH = 40;

/** `~/.chatroom/fleets` — the parent of every scoped workspace host root. */
// fallow-ignore-next-line unused-export
export function fleetsRoot(homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'fleets');
}

/** `~/.chatroom/fleets/<urlHash>` — the scope root for one Convex URL. */
export function fleetDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetsRoot(homeDir), convexUrlScopeHash(convexUrl));
}

/** `~/.chatroom/fleet` — the retired global root from one-daemon installs. */
// fallow-ignore-next-line unused-export
export function legacyFleetDir(homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'fleet');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.sock` — retained for stale-file cleanup. */
export function socketPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.sock');
}

/** `~/.chatroom/fleets/<urlHash>/state.json` — the host id record file. */
export function statePath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'state.json');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.pid` — the workspace host PID file. */
export function pidPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.pid');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.log` — detached daemon stdout and stderr. */
export function logPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.log');
}

/** `~/.chatroom/fleets/<urlHash>/workspaces` — the copied workspace roots. */
export function workspacesDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'workspaces');
}

/** Reject a key that could escape the workspaces directory. */
export function assertWorkspaceKey(key: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`Invalid workspace key: ${key}`);
  }
}

/**
 * True when a `workspaces/` entry name is a copy root for `chatroomId`.
 * A Convex chatroom id has a fixed length, so a suffix match cannot name a
 * different chatroom.
 */
export function isWorkspaceKeyForChatroom(name: string, chatroomId: string): boolean {
  return name === chatroomId || name.endsWith(`-${chatroomId}`);
}

/** Turn the parent workspace folder name into a safe project prefix. */
function projectKeyPrefix(sourceWorkingDir: string | undefined): string {
  if (sourceWorkingDir === undefined) return '';
  return basename(sourceWorkingDir)
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_PROJECT_KEY_LENGTH)
    .replace(/-+$/g, '');
}

/** `<project>-<chatroomId>`, or `<chatroomId>` when no project prefix is usable. */
function workspaceKeyForChatroom(chatroomId: string, sourceWorkingDir: string | undefined): string {
  assertWorkspaceKey(chatroomId);
  const project = projectKeyPrefix(sourceWorkingDir);
  const key = project.length > 0 ? `${project}-${chatroomId}` : chatroomId;
  assertWorkspaceKey(key);
  return key;
}

/**
 * `~/.chatroom/fleets/<urlHash>/workspaces/<project>-<chatroomId>` — the copied
 * root. The key is `<chatroomId>` alone when no project prefix is usable.
 */
export function workspaceDirForChatroom(
  chatroomId: string,
  sourceWorkingDir: string | undefined,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  return join(
    workspacesDir(homeDir, convexUrl),
    workspaceKeyForChatroom(chatroomId, sourceWorkingDir)
  );
}

/** Create the scoped host directory tree with owner-only modes. */
export async function ensureFleetDir(
  homeDir: string = homedir(),
  convexUrl?: string
): Promise<void> {
  await fs.mkdir(fleetsRoot(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetsRoot(homeDir), FLEET_DIR_MODE);
  await fs.mkdir(fleetDir(homeDir, convexUrl), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetDir(homeDir, convexUrl), FLEET_DIR_MODE);
}
