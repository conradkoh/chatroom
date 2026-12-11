/**
 * `chatroom ephemeral probe` — the in-container probe.
 *
 * Runs inside the container. Reads the read-only credential mount, then writes
 * exactly one JSON line. No daemon, no network and no host access. The daemon
 * captures this line and never forwards it to a terminal.
 */

import * as fs from 'node:fs/promises';

import { CREDENTIAL_MOUNT_PATH } from '../../daemon/ephemeral/paths.js';
import { getVersion } from '../../version.js';

export async function ephemeralProbe(): Promise<void> {
  let credential: string | null = null;
  try {
    const value = (await fs.readFile(CREDENTIAL_MOUNT_PATH, 'utf8')).trim();
    credential = value.length > 0 ? value : null;
  } catch {
    credential = null;
  }

  if (credential === null) {
    process.stdout.write(`${JSON.stringify({ v: 1, error: 'credential-unreadable' })}\n`);
    process.exit(1);
  }

  process.stdout.write(
    `${JSON.stringify({ v: 1, credential, version: getVersion(), pong: true })}\n`
  );
}
