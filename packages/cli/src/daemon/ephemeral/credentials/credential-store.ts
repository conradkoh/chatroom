/**
 * Per-machine credential store.
 *
 * A credential is 32 random bytes as base64url, written atomically to
 * `~/.chatroom/fleet/credentials/<credentialId>.token` with mode 0600. The
 * fleet mounts that file read-only into exactly one machine. The value is a
 * statement of identity, not transport access: the daemon compares the value
 * that the probe in the machine returns with the file it minted.
 *
 * The same directory also holds the minted backend machine credential
 * (`.auth-token`) and, when the host has one, the host GitHub token
 * (`.github-token`). Each file is owner-only and mounted read-only into exactly
 * one machine.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';

import {
  FILE_MODE,
  authCredentialPath,
  credentialPath,
  ensureFleetDir,
  githubTokenPath,
} from '../paths.js';

const CREDENTIAL_BYTES = 32;

/**
 * Create the credential path as an empty owner-only file.
 *
 * Measured: Docker accepts a bind mount whose host source is missing at
 * `create` time, then creates a directory at that source on `start`. So the
 * path must exist before `create`. The value is written after `create` and
 * before `start`; the machine never starts with an empty file because the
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

/** Create the machine-credential path as an empty owner-only file. */
export async function prepareAuthCredentialPath(
  credentialId: string,
  homeDir?: string
): Promise<string> {
  await ensureFleetDir(homeDir);
  const path = authCredentialPath(credentialId, homeDir);
  const handle = await fs.open(path, 'wx', FILE_MODE);
  await handle.close();
  await fs.chmod(path, FILE_MODE);
  return path;
}

/**
 * Write a supplied value into a prepared file, in place.
 *
 * The write must keep the inode that Docker bound at create time. A
 * temp-and-rename replacement can leave the machine attached to the empty
 * inode on a shared-filesystem host, so the create path uses this function.
 */
async function writeInPlace(path: string, value: string): Promise<void> {
  const handle = await fs.open(path, 'r+');
  try {
    await handle.truncate(0);
    await handle.write(value, 0, 'utf8');
  } finally {
    await handle.close();
  }
  await fs.chmod(path, FILE_MODE);
}

/** Write a supplied value into the prepared probe credential file. */
// fallow-ignore-next-line unused-export
export async function writeCredentialValue(
  credentialId: string,
  value: string,
  homeDir?: string
): Promise<void> {
  await writeInPlace(credentialPath(credentialId, homeDir), value);
}

/** Mint and write the random probe value into its prepared file. */
export async function writePreparedCredential(
  credentialId: string,
  homeDir?: string
): Promise<string> {
  const value = randomBytes(CREDENTIAL_BYTES).toString('base64url');
  await writeCredentialValue(credentialId, value, homeDir);
  return value;
}

/** Write the minted backend token into the prepared auth file. */
export async function writeAuthCredential(
  credentialId: string,
  value: string,
  homeDir?: string
): Promise<void> {
  await writeInPlace(authCredentialPath(credentialId, homeDir), value);
}

/** Create the GitHub token path as an empty owner-only file. */
export async function prepareGitHubTokenPath(
  githubTokenId: string,
  homeDir?: string
): Promise<string> {
  await ensureFleetDir(homeDir);
  const path = githubTokenPath(githubTokenId, homeDir);
  const handle = await fs.open(path, 'wx', FILE_MODE);
  await handle.close();
  await fs.chmod(path, FILE_MODE);
  return path;
}

/** Write the host GitHub token into the prepared file, in place. */
export async function writeGitHubToken(
  githubTokenId: string,
  value: string,
  homeDir?: string
): Promise<void> {
  await writeInPlace(githubTokenPath(githubTokenId, homeDir), value);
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

/** Revoke one machine credential file. A missing file is not an error. */
export async function revokeAuthCredential(credentialId: string, homeDir?: string): Promise<void> {
  try {
    await fs.unlink(authCredentialPath(credentialId, homeDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** Revoke one GitHub token file. A missing file is not an error. */
export async function revokeGitHubToken(githubTokenId: string, homeDir?: string): Promise<void> {
  try {
    await fs.unlink(githubTokenPath(githubTokenId, homeDir));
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
