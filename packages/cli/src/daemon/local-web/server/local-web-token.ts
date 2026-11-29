/**
 * Per-daemon local web token.
 *
 * The local web API exposes every room's agent output, logs, daemon state and `cli.handoff`.
 * On macOS `host.docker.internal` reaches host loopback, so a breakout container could reach it.
 * The token is the boundary: the daemon rotates it on every start and only host-side processes
 * can read the file (`~/.chatroom` is never mounted into containers).
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TOKEN_BYTES = 32;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** `~/.chatroom/daemon/<machineId>/local-web.token`. */
// fallow-ignore-next-line unused-export
export function localWebTokenPath(machineId: string, homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'daemon', machineId, 'local-web.token');
}

/** Writes a fresh token atomically (tmp + rename), mode 0600, directory 0700. */
export async function rotateLocalWebToken(
  machineId: string,
  homeDir: string = homedir()
): Promise<string> {
  const dir = join(homeDir, '.chatroom', 'daemon', machineId);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const path = localWebTokenPath(machineId, homeDir);
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  await fs.writeFile(temp, token, { mode: FILE_MODE });
  await fs.rename(temp, path);
  // writeFile's mode only applies on create; the file may already exist.
  await fs.chmod(path, FILE_MODE);
  return token;
}

export function readLocalWebTokenSync(
  machineId: string,
  homeDir: string = homedir()
): string | null {
  try {
    const token = readFileSync(localWebTokenPath(machineId, homeDir), 'utf8').trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/** Constant-time comparison; a missing or empty presented token never matches. */
export function tokensEqual(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
