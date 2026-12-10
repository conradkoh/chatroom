import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { credentialPath } from '../paths.js';
import {
  credentialsEqual,
  mintCredential,
  prepareCredentialPath,
  readCredential,
  revokeCredential,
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

  it('mints an owner-only file and reads the same value', async () => {
    const value = await mintCredential('cred-1', home);
    expect(value.length).toBeGreaterThanOrEqual(40);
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
    await mintCredential('cred-1', home);
    await revokeCredential('cred-1', home);
    expect(await readCredential('cred-1', home)).toBeNull();
    await expect(revokeCredential('cred-1', home)).resolves.toBeUndefined();
  });

  it('compares in constant time and rejects missing values', () => {
    expect(credentialsEqual('abc', 'abc')).toBe(true);
    expect(credentialsEqual('abc', 'abd')).toBe(false);
    expect(credentialsEqual('abc', 'abcd')).toBe(false);
    expect(credentialsEqual(undefined, 'abc')).toBe(false);
    expect(credentialsEqual('abc', null)).toBe(false);
  });
});
