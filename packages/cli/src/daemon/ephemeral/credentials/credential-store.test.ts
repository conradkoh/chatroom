import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { authCredentialPath, credentialPath, githubTokenPath } from '../paths.js';
import {
  credentialsEqual,
  prepareAuthCredentialPath,
  prepareCredentialPath,
  prepareGitHubTokenPath,
  readCredential,
  revokeAuthCredential,
  revokeCredential,
  revokeGitHubToken,
  writeAuthCredential,
  writeCredentialValue,
  writeGitHubToken,
  writePreparedCredential,
} from './credential-store.js';

describe('credential store', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-credentials-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('writes a URL-safe value of 32 bytes into an owner-only file', async () => {
    await prepareCredentialPath('cred-1', home);
    const value = await writePreparedCredential('cred-1', home);
    // 32 bytes encode to 43 base64url characters.
    expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await stat(credentialPath('cred-1', home))).mode & 0o777).toBe(0o600);
    expect(await readCredential('cred-1', home)).toBe(value);
  });

  it('prepares an empty owner-only path before create', async () => {
    const path = await prepareCredentialPath('cred-1', home);
    expect(path).toBe(credentialPath('cred-1', home));
    expect((await stat(path)).isFile()).toBe(true);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readCredential('cred-1', home)).toBeNull();
  });

  it('writes the value into the prepared inode', async () => {
    const path = await prepareCredentialPath('cred-1', home);
    const before = (await stat(path)).ino;
    const value = await writePreparedCredential('cred-1', home);
    const after = await stat(path);
    expect(after.ino).toBe(before);
    expect((after.mode & 0o777).toString(8)).toBe('600');
    expect(await readCredential('cred-1', home)).toBe(value);
  });

  it('returns null for a missing credential', async () => {
    expect(await readCredential('missing', home)).toBeNull();
  });

  it('revokes idempotently', async () => {
    await prepareCredentialPath('cred-1', home);
    await writePreparedCredential('cred-1', home);
    await revokeCredential('cred-1', home);
    expect(await readCredential('cred-1', home)).toBeNull();
    await expect(revokeCredential('cred-1', home)).resolves.toBeUndefined();
  });

  it('writes a supplied machine credential into its prepared auth file', async () => {
    const path = await prepareAuthCredentialPath('cred-2', home);
    const before = (await stat(path)).ino;
    await writeAuthCredential('cred-2', 'crm_minted-token', home);
    const after = await stat(authCredentialPath('cred-2', home));
    expect(after.ino).toBe(before);
    expect((after.mode & 0o777).toString(8)).toBe('600');
    expect(await stat(path)).toBeTruthy();
    await revokeAuthCredential('cred-2', home);
    await expect(stat(authCredentialPath('cred-2', home))).rejects.toThrow();
    await expect(revokeAuthCredential('cred-2', home)).resolves.toBeUndefined();
  });

  it('writes a supplied value into the probe file in place', async () => {
    await prepareCredentialPath('cred-1', home);
    await writeCredentialValue('cred-1', 'probe-value', home);
    expect(await readCredential('cred-1', home)).toBe('probe-value');
  });

  it('writes the host GitHub token into its prepared owner-only file', async () => {
    const path = await prepareGitHubTokenPath('gh-1', home);
    expect(path).toBe(githubTokenPath('gh-1', home));
    const before = (await stat(path)).ino;
    await writeGitHubToken('gh-1', 'ghp_host-token', home);
    const after = await stat(githubTokenPath('gh-1', home));
    expect(after.ino).toBe(before);
    expect((after.mode & 0o777).toString(8)).toBe('600');
    await revokeGitHubToken('gh-1', home);
    await expect(stat(githubTokenPath('gh-1', home))).rejects.toThrow();
    await expect(revokeGitHubToken('gh-1', home)).resolves.toBeUndefined();
  });

  it('compares in constant time and rejects missing values', () => {
    expect(credentialsEqual('abc', 'abc')).toBe(true);
    expect(credentialsEqual('abc', 'abd')).toBe(false);
    expect(credentialsEqual('abc', 'abcd')).toBe(false);
    expect(credentialsEqual(undefined, 'abc')).toBe(false);
    expect(credentialsEqual('abc', null)).toBe(false);
  });
});
