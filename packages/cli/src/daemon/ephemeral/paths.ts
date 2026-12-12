/**
 * Fleet paths.
 *
 * The fleet root is scoped per Convex URL: one fleet daemon and one state root
 * per `(home dir, Convex URL)` pair. Every path in this file is derived from
 * the same `homeDir` and `convexUrl` parameters, so two backends can never
 * share fleet state. The legacy `~/.chatroom/fleet` root is kept for the
 * one-time retirement of pre-scope installs.
 */

import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { convexUrlScopeHash } from '../../infrastructure/convex/url-scope.js';

/** Owner-only directory mode for the fleet directory and its children. */
const FLEET_DIR_MODE = 0o700;
/** Owner-only file mode for the state, PID and credential files. */
export const FILE_MODE = 0o600;
/** Read-only path where the probe credential file is mounted inside a container. */
export const CREDENTIAL_MOUNT_PATH = '/run/chatroom/fleet/credential';
/** Read-only path where the machine credential file is mounted inside a container. */
export const AUTH_CREDENTIAL_MOUNT_PATH = '/run/chatroom/fleet/auth-token';
/** Read-only path where the host GitHub token file is mounted inside a container. */
export const GITHUB_TOKEN_MOUNT_PATH = '/run/chatroom/fleet/github-token';
/** Read-write path where the per-chatroom copied workspace is mounted. */
export const WORKSPACE_MOUNT_PATH = '/workspace';

/**
 * Non-secret environment keys that the host injects at create.
 *
 * The machine id is absent on purpose. Docker sets the container hostname to the
 * first 12 characters of the container id, which is the machine id that the host
 * mints and registers. The host cannot know that id before `docker create`, and
 * Docker environment variables are fixed at create time.
 */
export const CONTAINER_ENV = {
  credentialFile: 'CHATROOM_MACHINE_CREDENTIAL_FILE',
  githubTokenFile: 'CHATROOM_GITHUB_TOKEN_FILE',
  image: 'CHATROOM_MACHINE_IMAGE',
  createdAt: 'CHATROOM_MACHINE_CREATED_AT',
  convexUrl: 'CHATROOM_CONVEX_URL',
} as const;

/** `~/.chatroom/fleets` — the parent of every scoped fleet root. */
// fallow-ignore-next-line unused-export
export function fleetsRoot(homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'fleets');
}

/** `~/.chatroom/fleets/<urlHash>` — the fleet root for one Convex URL. */
export function fleetDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetsRoot(homeDir), convexUrlScopeHash(convexUrl));
}

/** `~/.chatroom/fleet` — the retired global root from one-daemon installs. */
// fallow-ignore-next-line unused-export
export function legacyFleetDir(homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'fleet');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.sock` — the host-local channel address. */
export function socketPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.sock');
}

/** `~/.chatroom/fleets/<urlHash>/state.json` — the versioned fleet record file. */
export function statePath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'state.json');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.pid` — the fleet daemon PID file. */
export function pidPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.pid');
}

/** `~/.chatroom/fleets/<urlHash>/fleet.log` — detached daemon stdout and stderr. */
export function logPath(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'fleet.log');
}

/** `~/.chatroom/fleets/<urlHash>/credentials` — one credential file per machine. */
export function credentialsDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'credentials');
}

/** `~/.chatroom/fleets/<urlHash>/outbox` — one pending backend delete per machine id. */
export function outboxDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'outbox');
}

/** `~/.chatroom/fleets/<urlHash>/outbox/<machineId>.json` — the pending delete. */
export function outboxPath(
  machineId: string,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  return join(outboxDir(homeDir, convexUrl), `${machineId}.json`);
}

/** `~/.chatroom/fleets/<urlHash>/credentials/<credentialId>.token`. */
export function credentialPath(
  credentialId: string,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  return join(credentialsDir(homeDir, convexUrl), `${credentialId}.token`);
}

/** `~/.chatroom/fleets/<urlHash>/credentials/<credentialId>.auth-token`. */
export function authCredentialPath(
  credentialId: string,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  return join(credentialsDir(homeDir, convexUrl), `${credentialId}.auth-token`);
}

/** `~/.chatroom/fleets/<urlHash>/credentials/<githubTokenId>.github-token`. */
export function githubTokenPath(
  githubTokenId: string,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  return join(credentialsDir(homeDir, convexUrl), `${githubTokenId}.github-token`);
}

/** `~/.chatroom/fleets/<urlHash>/workspaces` — one copied workspace per chatroom. */
// fallow-ignore-next-line unused-export
export function workspacesDir(homeDir: string = homedir(), convexUrl?: string): string {
  return join(fleetDir(homeDir, convexUrl), 'workspaces');
}

/** Reject a key that could escape the workspaces directory. */
function assertWorkspaceKey(key: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`Invalid workspace key: ${key}`);
  }
}

/** `~/.chatroom/fleets/<urlHash>/workspaces/<chatroomId>` — the only workspace mount. */
export function workspaceDirForChatroom(
  chatroomId: string,
  homeDir: string = homedir(),
  convexUrl?: string
): string {
  assertWorkspaceKey(chatroomId);
  return join(workspacesDir(homeDir, convexUrl), chatroomId);
}

/** Create the scoped fleet directory tree with owner-only modes. */
export async function ensureFleetDir(
  homeDir: string = homedir(),
  convexUrl?: string
): Promise<void> {
  await fs.mkdir(fleetsRoot(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetsRoot(homeDir), FLEET_DIR_MODE);
  await fs.mkdir(fleetDir(homeDir, convexUrl), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetDir(homeDir, convexUrl), FLEET_DIR_MODE);
  await fs.mkdir(credentialsDir(homeDir, convexUrl), {
    recursive: true,
    mode: FLEET_DIR_MODE,
  });
  await fs.chmod(credentialsDir(homeDir, convexUrl), FLEET_DIR_MODE);
}
