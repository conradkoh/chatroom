import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  readBreakoutCredential,
  removeBreakoutCredential,
  writeBreakoutCredential,
} from './claude-credential-store.js';

const PROD_URL = 'https://chatroom-cloud.duskfare.com';
const LOCAL_URL = 'http://localhost:3210';

describe('claude credential store', () => {
  let home: string;
  /** The on-disk location the contract promises; asserted literally, not via internals. */
  const credentialDir = (): string => join(home, '.chatroom', 'breakout');
  const credentialPath = (): string => join(credentialDir(), 'claude-credential.json');

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-credential-store-'));
    vi.stubEnv('HOME', home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('returns null when no credential file exists', async () => {
    await expect(readBreakoutCredential(PROD_URL)).resolves.toBeNull();
  });

  it('round-trips a credential with its kind, secret and a numeric updatedAt', async () => {
    await writeBreakoutCredential(PROD_URL, { kind: 'oauth_token', secret: 'sk-ant-oat-1' });

    const stored = await readBreakoutCredential(PROD_URL);

    expect(stored).toMatchObject({ kind: 'oauth_token', secret: 'sk-ant-oat-1' });
    expect(typeof stored?.updatedAt).toBe('number');
  });

  it('keys credentials independently per Convex URL', async () => {
    await writeBreakoutCredential(PROD_URL, { kind: 'oauth_token', secret: 'sk-ant-oat-prod' });
    await writeBreakoutCredential(LOCAL_URL, { kind: 'api_key', secret: 'sk-ant-api-local' });

    await expect(readBreakoutCredential(PROD_URL)).resolves.toMatchObject({
      kind: 'oauth_token',
      secret: 'sk-ant-oat-prod',
    });
    await expect(readBreakoutCredential(LOCAL_URL)).resolves.toMatchObject({
      kind: 'api_key',
      secret: 'sk-ant-api-local',
    });
  });

  it('removes only the requested URL and reports whether it existed', async () => {
    await writeBreakoutCredential(PROD_URL, { kind: 'oauth_token', secret: 'sk-ant-oat-prod' });
    await writeBreakoutCredential(LOCAL_URL, { kind: 'api_key', secret: 'sk-ant-api-local' });

    await expect(removeBreakoutCredential(PROD_URL)).resolves.toBe(true);
    await expect(removeBreakoutCredential(PROD_URL)).resolves.toBe(false);

    await expect(readBreakoutCredential(PROD_URL)).resolves.toBeNull();
    await expect(readBreakoutCredential(LOCAL_URL)).resolves.toMatchObject({
      secret: 'sk-ant-api-local',
    });
  });

  it('writes the file with mode 0600 inside a 0700 directory', async () => {
    await writeBreakoutCredential(PROD_URL, { kind: 'oauth_token', secret: 'sk-ant-oat-1' });

    expect(statSync(credentialPath()).mode & 0o777).toBe(0o600);
    expect(statSync(credentialDir()).mode & 0o777).toBe(0o700);
  });

  it('treats malformed JSON as no credential without throwing', async () => {
    mkdirSync(credentialDir(), { recursive: true });
    writeFileSync(credentialPath(), '{ not json');
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(readBreakoutCredential(PROD_URL)).resolves.toBeNull();
  });

  it('treats an entry without a usable kind or secret as no credential', async () => {
    mkdirSync(credentialDir(), { recursive: true });
    writeFileSync(
      credentialPath(),
      JSON.stringify({
        version: 1,
        entries: {
          [PROD_URL]: { kind: 'oauth_token', secret: '', updatedAt: 1 },
          [LOCAL_URL]: { kind: 'bogus', secret: 'sk-x', updatedAt: 1 },
        },
      })
    );

    await expect(readBreakoutCredential(PROD_URL)).resolves.toBeNull();
    await expect(readBreakoutCredential(LOCAL_URL)).resolves.toBeNull();
  });
});
