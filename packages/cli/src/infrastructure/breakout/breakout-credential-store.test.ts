import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  readBreakoutCredential,
  readBreakoutCredentials,
  removeBreakoutCredential,
  writeBreakoutCredential,
} from './breakout-credential-store.js';

const PROD_URL = 'https://chatroom-cloud.duskfare.com';
const LOCAL_URL = 'http://localhost:3210';

describe('breakout credential store', () => {
  let home: string;
  /** The on-disk locations the contract promises; asserted literally, not via internals. */
  const credentialDir = (): string => join(home, '.chatroom', 'breakout');
  const storePath = (): string => join(credentialDir(), 'credentials.json');
  const legacyPath = (): string => join(credentialDir(), 'claude-credential.json');

  /** Writes a raw JSON document where the store keeps its files. */
  const writeRaw = (path: string, content: unknown): void => {
    mkdirSync(credentialDir(), { recursive: true, mode: 0o700 });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), {
      mode: 0o600,
    });
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-credential-store-'));
    vi.stubEnv('HOME', home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('returns no credentials and no opencode credential when no file exists', async () => {
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toEqual({});
    await expect(readBreakoutCredential(PROD_URL, 'opencode')).resolves.toBeNull();
  });

  it('round-trips one credential per provider in the v2 file', async () => {
    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'oauth_token',
      secret: 'sk-ant-oat-1',
    });
    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key-1',
    });

    const file = JSON.parse(readFileSync(storePath(), 'utf8')) as {
      version: number;
      entries: Record<string, Record<string, { updatedAt: unknown }>>;
    };
    expect(file).toEqual({
      version: 2,
      entries: {
        [PROD_URL]: {
          anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-1', updatedAt: expect.any(Number) },
          opencode: { kind: 'api_key', secret: 'oc-go-key-1', updatedAt: expect.any(Number) },
        },
      },
    });
    expect(typeof file.entries[PROD_URL]?.anthropic?.updatedAt).toBe('number');
    expect(typeof file.entries[PROD_URL]?.opencode?.updatedAt).toBe('number');

    await expect(readBreakoutCredential(PROD_URL, 'opencode')).resolves.toMatchObject({
      kind: 'api_key',
      secret: 'oc-go-key-1',
    });
    await expect(readBreakoutCredential(PROD_URL, 'anthropic')).resolves.toMatchObject({
      kind: 'oauth_token',
      secret: 'sk-ant-oat-1',
    });
  });

  it('isolates credentials per Convex URL', async () => {
    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'oauth_token',
      secret: 'sk-ant-oat-prod',
    });
    await writeBreakoutCredential(LOCAL_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-local',
    });

    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      anthropic: { secret: 'sk-ant-oat-prod' },
    });
    await expect(readBreakoutCredentials(PROD_URL)).resolves.not.toHaveProperty('opencode');
    await expect(readBreakoutCredentials(LOCAL_URL)).resolves.toMatchObject({
      opencode: { secret: 'oc-local' },
    });
    await expect(readBreakoutCredentials(LOCAL_URL)).resolves.not.toHaveProperty('anthropic');
  });

  it('writing opencode never touches an existing anthropic entry, and the reverse', async () => {
    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'api_key',
      secret: 'sk-ant-api-keep',
    });
    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-new',
    });
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      anthropic: { kind: 'api_key', secret: 'sk-ant-api-keep' },
      opencode: { secret: 'oc-new' },
    });

    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'oauth_token',
      secret: 'sk-ant-oat-new',
    });
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-new' },
      opencode: { kind: 'api_key', secret: 'oc-new' },
    });
  });

  it('removes one provider and keeps the other, in both directions', async () => {
    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'oauth_token',
      secret: 'sk-ant-oat-1',
    });
    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key-1',
    });

    await expect(removeBreakoutCredential(PROD_URL, 'opencode')).resolves.toBe(true);
    await expect(removeBreakoutCredential(PROD_URL, 'opencode')).resolves.toBe(false);
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      anthropic: { secret: 'sk-ant-oat-1' },
    });
    await expect(readBreakoutCredentials(PROD_URL)).resolves.not.toHaveProperty('opencode');

    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key-2',
    });
    await expect(removeBreakoutCredential(PROD_URL, 'anthropic')).resolves.toBe(true);
    await expect(removeBreakoutCredential(PROD_URL, 'anthropic')).resolves.toBe(false);
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      opencode: { secret: 'oc-go-key-2' },
    });
    await expect(readBreakoutCredentials(PROD_URL)).resolves.not.toHaveProperty('anthropic');
  });

  it('reads a legacy v1 Claude token as anthropic and never rewrites the legacy file', async () => {
    const legacy = JSON.stringify({
      version: 1,
      entries: {
        [PROD_URL]: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 },
      },
    });
    writeRaw(legacyPath(), legacy);
    const before = readFileSync(legacyPath());

    await expect(readBreakoutCredentials(PROD_URL)).resolves.toEqual({
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 },
    });

    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key-1',
    });

    expect(readFileSync(legacyPath()).equals(before)).toBe(true);
    await expect(readBreakoutCredentials(PROD_URL)).resolves.toMatchObject({
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy' },
      opencode: { kind: 'api_key', secret: 'oc-go-key-1' },
    });
  });

  it('lets a v2 anthropic entry shadow the legacy secret', async () => {
    writeRaw(legacyPath(), {
      version: 1,
      entries: { [PROD_URL]: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 } },
    });
    await writeBreakoutCredential(PROD_URL, 'anthropic', {
      kind: 'api_key',
      secret: 'sk-ant-api-v2',
    });

    await expect(readBreakoutCredential(PROD_URL, 'anthropic')).resolves.toMatchObject({
      kind: 'api_key',
      secret: 'sk-ant-api-v2',
    });
  });

  it('treats a corrupt v2 file as empty and warns instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeRaw(storePath(), '{ not json');

    await expect(readBreakoutCredentials(PROD_URL)).resolves.toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('drops unusable v2 entries and falls back to the legacy anthropic token', async () => {
    writeRaw(legacyPath(), {
      version: 1,
      entries: { [PROD_URL]: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 } },
    });
    writeRaw(storePath(), {
      version: 2,
      entries: {
        [PROD_URL]: {
          anthropic: { kind: 'api_key', secret: '', updatedAt: 1 },
          opencode: { kind: 'bogus', secret: 'oc-bad', updatedAt: 1 },
        },
      },
    });

    await expect(readBreakoutCredentials(PROD_URL)).resolves.toEqual({
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 },
    });
  });

  it('keeps credentials.json at 0600 inside a 0700 directory', async () => {
    await writeBreakoutCredential(PROD_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key-1',
    });

    expect(statSync(storePath()).mode & 0o777).toBe(0o600);
    expect(statSync(credentialDir()).mode & 0o777).toBe(0o700);
  });
});
