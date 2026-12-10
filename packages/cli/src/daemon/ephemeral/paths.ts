/**
 * Fleet paths.
 *
 * The fleet keeps its own directory under `~/.chatroom/fleet`, separate from the
 * machine daemon's PID file and state directory. Every path in this file is
 * derived from one `homeDir` parameter so tests can use a temporary root.
 */

import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

/** `~/.chatroom/fleet`. */
export function fleetDir(homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'fleet');
}

/** `~/.chatroom/fleet/fleet.sock` — the host-local channel address. */
export function socketPath(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'fleet.sock');
}

/** `~/.chatroom/fleet/state.json` — the versioned fleet record file. */
export function statePath(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'state.json');
}

/** `~/.chatroom/fleet/fleet.pid` — the fleet daemon PID file. */
export function pidPath(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'fleet.pid');
}

/** `~/.chatroom/fleet/fleet.log` — detached daemon stdout and stderr. */
export function logPath(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'fleet.log');
}

/** `~/.chatroom/fleet/credentials` — one credential file per ephemeral machine. */
export function credentialsDir(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'credentials');
}

/** `~/.chatroom/fleet/outbox` — one pending backend delete per machine id. */
export function outboxDir(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'outbox');
}

/** `~/.chatroom/fleet/outbox/<machineId>.json` — the pending backend delete. */
export function outboxPath(machineId: string, homeDir: string = homedir()): string {
  return join(outboxDir(homeDir), `${machineId}.json`);
}

/** `~/.chatroom/fleet/credentials/<credentialId>.token`. */
export function credentialPath(credentialId: string, homeDir: string = homedir()): string {
  return join(credentialsDir(homeDir), `${credentialId}.token`);
}

/** `~/.chatroom/fleet/credentials/<credentialId>.auth-token`. */
export function authCredentialPath(credentialId: string, homeDir: string = homedir()): string {
  return join(credentialsDir(homeDir), `${credentialId}.auth-token`);
}

/** `~/.chatroom/fleet/credentials/<githubTokenId>.github-token`. */
export function githubTokenPath(githubTokenId: string, homeDir: string = homedir()): string {
  return join(credentialsDir(homeDir), `${githubTokenId}.github-token`);
}

/** `~/.chatroom/fleet/workspaces` — one copied workspace per ephemeral chatroom. */
// fallow-ignore-next-line unused-export
export function workspacesDir(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'workspaces');
}

/** Reject a key that could escape the workspaces directory. */
function assertWorkspaceKey(key: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`Invalid workspace key: ${key}`);
  }
}

/** `~/.chatroom/fleet/workspaces/<chatroomId>` — the machine's only workspace mount. */
export function workspaceDirForChatroom(chatroomId: string, homeDir: string = homedir()): string {
  assertWorkspaceKey(chatroomId);
  return join(workspacesDir(homeDir), chatroomId);
}

/** Create the fleet directory tree with owner-only modes. */
export async function ensureFleetDir(homeDir: string = homedir()): Promise<void> {
  await fs.mkdir(fleetDir(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetDir(homeDir), FLEET_DIR_MODE);
  await fs.mkdir(credentialsDir(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(credentialsDir(homeDir), FLEET_DIR_MODE);
}
