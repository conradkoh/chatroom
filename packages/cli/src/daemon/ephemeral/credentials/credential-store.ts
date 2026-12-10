/**
 * Per-container credential store.
 *
 * A credential is 32 random bytes as base64url, written atomically to
 * `~/.chatroom/fleet/credentials/<credentialId>.token` with mode 0600. The
 * fleet mounts that file read-only into exactly one container. The value is a
 * statement of identity, not transport access: the daemon compares the value
 * that the in-container probe returns with the file it minted.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';

import { FILE_MODE, credentialPath, ensureFleetDir } from '../paths.js';

const CREDENTIAL_BYTES = 32;

/**
 * Create the credential path as an empty owner-only file.
 *
 * Docker rejects a bind mount whose host source is missing (HTTP 400), so the
 * path must exist before `create`. The value is written after `create` and
 * before `start`; the container never starts with an empty file because the
 * create use case checks the value is a regular file before it starts.
 */
export async function prepareCredentialPath(
  credentialId: string,
  homeDir?: string
): Promise<string> {
  await ensureFleetDir(homeDir);
  const path = credentialPath(credentialId, homeDir);
  const handle = await fs.open(path, 'wx', FILE_MODE);
  await handle.close();
  await fs.chmod(path, FILE_MODE);
  return path;
}

/**
 * Write the credential value into the prepared file, in place.
 *
 * The write must keep the inode that Docker bound at create time. A
 * temp-and-rename replacement can leave the container attached to the empty
 * inode on a shared-filesystem host, so the create path uses this function.
 */
export async function writePreparedCredential(
  credentialId: string,
  homeDir?: string
): Promise<string> {
  const path = credentialPath(credentialId, homeDir);
  const value = randomBytes(CREDENTIAL_BYTES).toString('base64url');
  const handle = await fs.open(path, 'r+');
  try {
    await handle.truncate(0);
    await handle.write(value, 0, 'utf8');
  } finally {
    await handle.close();
  }
  await fs.chmod(path, FILE_MODE);
  return value;
}

/** Mint one credential and return its value. The file is the only delivery path. */
// fallow-ignore-next-line unused-export
export async function mintCredential(credentialId: string, homeDir?: string): Promise<string> {
  await ensureFleetDir(homeDir);
  const path = credentialPath(credentialId, homeDir);
  const value = randomBytes(CREDENTIAL_BYTES).toString('base64url');
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  await fs.writeFile(temp, value, { mode: FILE_MODE });
  await fs.rename(temp, path);
  // writeFile's mode only applies on create; the file may already exist.
  await fs.chmod(path, FILE_MODE);
  return value;
}

/** Read one credential. Returns null when the file is missing or empty. */
export async function readCredential(
  credentialId: string,
  homeDir?: string
): Promise<string | null> {
  try {
    const value = (await fs.readFile(credentialPath(credentialId, homeDir), 'utf8')).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Revoke one credential. A missing file is not an error. */
export async function revokeCredential(credentialId: string, homeDir?: string): Promise<void> {
  try {
    await fs.unlink(credentialPath(credentialId, homeDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** Constant-time comparison. A missing presented or expected value never matches. */
export function credentialsEqual(presented: string | undefined, expected: string | null): boolean {
  if (!presented || !expected) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
