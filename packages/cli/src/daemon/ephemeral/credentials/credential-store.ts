/**
 * Per-machine credential store.
 *
 * A credential is 32 random bytes as base64url, written atomically to
 * `~/.chatroom/fleets/<urlHash>/credentials/<credentialId>.token` with mode
 * 0600. The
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
 * Create one credential file as an empty owner-only file.
 *
 * Measured: Docker accepts a bind mount whose host source is missing at
 * `create` time, then creates a directory at that source on `start`. So the
 * path must exist before `create`. The value is written after `create` and
 * before `start`; the machine never starts with an empty file because the
 * create use case checks the value is a regular file before it starts.
 */
async function prepareOwnerOnlyFile(
  path: string,
  homeDir: string | undefined,
  convexUrl: string | undefined
): Promise<string> {
  await ensureFleetDir(homeDir, convexUrl);
  const handle = await fs.open(path, 'wx', FILE_MODE);
  await handle.close();
  await fs.chmod(path, FILE_MODE);
  return path;
}

/** Prepare the probe credential path. */
export async function prepareCredentialPath(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<string> {
  return prepareOwnerOnlyFile(credentialPath(credentialId, homeDir, convexUrl), homeDir, convexUrl);
}

/** Prepare the machine-credential path. */
export async function prepareAuthCredentialPath(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<string> {
  return prepareOwnerOnlyFile(
    authCredentialPath(credentialId, homeDir, convexUrl),
    homeDir,
    convexUrl
  );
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
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await writeInPlace(credentialPath(credentialId, homeDir, convexUrl), value);
}

/** Mint and write the random probe value into its prepared file. */
export async function writePreparedCredential(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<string> {
  const value = randomBytes(CREDENTIAL_BYTES).toString('base64url');
  await writeCredentialValue(credentialId, value, homeDir, convexUrl);
  return value;
}

/** Write the minted backend token into the prepared auth file. */
export async function writeAuthCredential(
  credentialId: string,
  value: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await writeInPlace(authCredentialPath(credentialId, homeDir, convexUrl), value);
}

/** Prepare the GitHub token path. */
export async function prepareGitHubTokenPath(
  githubTokenId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<string> {
  return prepareOwnerOnlyFile(
    githubTokenPath(githubTokenId, homeDir, convexUrl),
    homeDir,
    convexUrl
  );
}

/** Write the host GitHub token into the prepared file, in place. */
export async function writeGitHubToken(
  githubTokenId: string,
  value: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await writeInPlace(githubTokenPath(githubTokenId, homeDir, convexUrl), value);
}

/** Read one credential. Returns null when the file is missing or empty. */
export async function readCredential(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<string | null> {
  try {
    const value = (
      await fs.readFile(credentialPath(credentialId, homeDir, convexUrl), 'utf8')
    ).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Remove one credential file. A missing file is not an error. */
async function revokeFile(path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** Revoke the probe credential file. */
export async function revokeCredential(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await revokeFile(credentialPath(credentialId, homeDir, convexUrl));
}

/** Revoke the machine credential file. */
export async function revokeAuthCredential(
  credentialId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await revokeFile(authCredentialPath(credentialId, homeDir, convexUrl));
}

/** Revoke the GitHub token file. */
export async function revokeGitHubToken(
  githubTokenId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await revokeFile(githubTokenPath(githubTokenId, homeDir, convexUrl));
}

/** Constant-time comparison. A missing presented or expected value never matches. */
export function credentialsEqual(presented: string | undefined, expected: string | null): boolean {
  if (!presented || !expected) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
