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
/** Read-only path where the credential file is mounted inside a container. */
export const CREDENTIAL_MOUNT_PATH = '/run/chatroom/fleet/credential';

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

/** `~/.chatroom/fleet/outbox` — one pending mirror entry per machine id. */
export function outboxDir(homeDir: string = homedir()): string {
  return join(fleetDir(homeDir), 'outbox');
}

/** `~/.chatroom/fleet/outbox/<machineId>.json` — the pending mirror entry. */
export function outboxPath(machineId: string, homeDir: string = homedir()): string {
  return join(outboxDir(homeDir), `${machineId}.json`);
}

/** `~/.chatroom/fleet/credentials/<credentialId>.token`. */
export function credentialPath(credentialId: string, homeDir: string = homedir()): string {
  return join(credentialsDir(homeDir), `${credentialId}.token`);
}

/** Create the fleet directory tree with owner-only modes. */
export async function ensureFleetDir(homeDir: string = homedir()): Promise<void> {
  await fs.mkdir(fleetDir(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(fleetDir(homeDir), FLEET_DIR_MODE);
  await fs.mkdir(credentialsDir(homeDir), { recursive: true, mode: FLEET_DIR_MODE });
  await fs.chmod(credentialsDir(homeDir), FLEET_DIR_MODE);
}
