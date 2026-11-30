import { describe, expect, it, vi } from 'vitest';

import {
  BreakoutCredentialCommandError,
  breakoutCredentialRemove,
  breakoutCredentialSet,
  breakoutCredentialStatus,
  type BreakoutCredentialCommandDeps,
  type CredentialSyncResult,
} from './breakout-credential.js';
import type { BreakoutCredentials } from '../../infrastructure/breakout/breakout-credential-store.js';

const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const SECRET = 'sk-ant-oat-abc';

interface Harness {
  deps: BreakoutCredentialCommandDeps;
  out: string[];
  warn: string[];
  readSecret: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  updateStatus: ReturnType<typeof vi.fn>;
  readAll: ReturnType<typeof vi.fn>;
}

/** Injected ports with captured output. Only the ports are faked, never internals. */
function makeHarness(
  overrides: {
    secret?: string;
    stored?: BreakoutCredentials;
    sync?: CredentialSyncResult;
  } = {}
): Harness {
  const out: string[] = [];
  const warn: string[] = [];
  const readSecret = vi.fn().mockResolvedValue(overrides.secret ?? SECRET);
  const write = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn().mockResolvedValue(true);
  const updateStatus = vi.fn().mockResolvedValue(overrides.sync ?? 'ok');
  const readAll = vi.fn().mockResolvedValue(overrides.stored ?? {});
  const deps: BreakoutCredentialCommandDeps = {
    convexUrl: CONVEX_URL,
    readSecret,
    readAll,
    write,
    remove,
    updateStatus,
    out: (line) => out.push(line),
    warn: (line) => warn.push(line),
  };
  return { deps, out, warn, readSecret, write, remove, updateStatus, readAll };
}

describe('breakoutCredentialSet', () => {
  it('stores an anthropic OAuth token by default and tells the backend only provider, configured and kind', async () => {
    const h = makeHarness();

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, 'anthropic', {
      kind: 'oauth_token',
      secret: SECRET,
    });
    expect(h.updateStatus).toHaveBeenCalledWith({
      provider: 'anthropic',
      configured: true,
      kind: 'oauth_token',
    });
    expect(h.out).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect([...h.out, ...h.warn].join('\n')).not.toContain(SECRET);
  });

  it('stores an anthropic API key when --api-key is set', async () => {
    const h = makeHarness({ secret: 'sk-ant-api-abc' });

    await breakoutCredentialSet({ apiKey: true }, h.deps);

    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, 'anthropic', {
      kind: 'api_key',
      secret: 'sk-ant-api-abc',
    });
    expect(h.updateStatus).toHaveBeenCalledWith({
      provider: 'anthropic',
      configured: true,
      kind: 'api_key',
    });
  });

  it('stores an OpenCode API key with a silent success for a matching secret', async () => {
    const h = makeHarness({ secret: 'oc-go-key' });

    await breakoutCredentialSet({ apiKey: false, provider: 'opencode' }, h.deps);

    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, 'opencode', {
      kind: 'api_key',
      secret: 'oc-go-key',
    });
    expect(h.updateStatus).toHaveBeenCalledWith({
      provider: 'opencode',
      configured: true,
      kind: 'api_key',
    });
    expect(h.out).toEqual(['✅ opencode credential stored for breakout rooms (kind: api_key)']);
    expect(h.warn).toEqual([]);
  });

  it('refuses --api-key with the opencode provider before reading any secret', async () => {
    const h = makeHarness();

    const error = await breakoutCredentialSet({ apiKey: true, provider: 'opencode' }, h.deps).catch(
      (e) => e
    );

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER_OPTION');
    expect(h.readSecret).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('refuses an unknown provider before reading any secret', async () => {
    const h = makeHarness();

    const error = await breakoutCredentialSet({ apiKey: false, provider: 'openai' }, h.deps).catch(
      (e) => e
    );

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER');
    expect(h.readSecret).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('warns when an opencode key looks like an Anthropic token but still stores it as an api_key', async () => {
    const h = makeHarness({ secret: 'sk-ant-oat-looks-wrong' });

    await breakoutCredentialSet({ apiKey: false, provider: 'opencode' }, h.deps);

    expect(h.warn.join('\n')).toContain('looks like an Anthropic credential');
    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, 'opencode', {
      kind: 'api_key',
      secret: 'sk-ant-oat-looks-wrong',
    });
  });

  it('warns on an anthropic prefix mismatch but still stores the value', async () => {
    const h = makeHarness({ secret: 'not-a-setup-token' });

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.warn.join('\n')).toContain('does not look like a Claude setup token');
    expect(h.write).toHaveBeenCalledOnce();
  });

  it('rejects an empty or whitespace secret before any write or status call', async () => {
    const h = makeHarness({ secret: '   ' });

    const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('EMPTY_CREDENTIAL');
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['unregistered', 'not registered for'],
    ['unauthenticated', 'Not authenticated for'],
  ] as const)('still prints success and a hint when the sync is %s', async (sync, hint) => {
    const h = makeHarness({ sync });

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.out).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(h.warn.join('\n')).toContain(hint);
  });

  it('prints the sync failure message when the backend update fails', async () => {
    const h = makeHarness({ sync: { failed: 'network down' } });

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.out).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(h.warn.join('\n')).toContain('network down');
  });
});

describe('breakoutCredentialRemove', () => {
  it('deletes the anthropic entry and reports it as not configured', async () => {
    const h = makeHarness();

    await breakoutCredentialRemove({}, h.deps);

    expect(h.remove).toHaveBeenCalledWith(CONVEX_URL, 'anthropic');
    expect(h.updateStatus).toHaveBeenCalledWith({ provider: 'anthropic', configured: false });
    expect(h.out).toContain('✅ anthropic credential removed for breakout rooms');
    expect(h.out).toContain('anthropic: not configured');
  });

  it('removes the opencode entry, syncs it, and does not mention a legacy credential', async () => {
    const h = makeHarness({
      stored: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
    });

    await breakoutCredentialRemove({ provider: 'opencode' }, h.deps);

    expect(h.remove).toHaveBeenCalledWith(CONVEX_URL, 'opencode');
    expect(h.updateStatus).toHaveBeenCalledWith({ provider: 'opencode', configured: false });
    expect(h.out).toContain('opencode: not configured');
    expect(h.warn.join('\n')).not.toContain('legacy Claude credential');
  });

  it('syncs anthropic as configured when a legacy token still remains after removal', async () => {
    const h = makeHarness({
      stored: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
    });

    await breakoutCredentialRemove({}, h.deps);

    expect(h.updateStatus).toHaveBeenCalledWith({
      provider: 'anthropic',
      configured: true,
      kind: 'oauth_token',
    });
    expect(h.out).toContain('anthropic: configured, kind: oauth_token');
    expect(h.warn.join('\n')).toContain('legacy Claude credential');
  });

  it('keeps the local removal when the backend update fails', async () => {
    const h = makeHarness({ sync: { failed: 'timeout' } });

    await breakoutCredentialRemove({}, h.deps);

    expect(h.remove).toHaveBeenCalledOnce();
    expect(h.out).toContain('anthropic: not configured');
    expect(h.warn.join('\n')).toContain('timeout');
  });

  it('refuses an unknown provider without removing anything', async () => {
    const h = makeHarness();

    const error = await breakoutCredentialRemove({ provider: 'openai' }, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER');
    expect(h.remove).not.toHaveBeenCalled();
  });
});

describe('breakoutCredentialStatus', () => {
  it('prints both providers as not configured when nothing is stored', async () => {
    const h = makeHarness({ stored: {} });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['anthropic: not configured', 'opencode: not configured']);
  });

  it('prints anthropic configured and opencode not configured', async () => {
    const h = makeHarness({
      stored: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
    });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['anthropic: configured, kind: oauth_token', 'opencode: not configured']);
  });

  it('prints opencode configured and anthropic not configured', async () => {
    const h = makeHarness({
      stored: { opencode: { kind: 'api_key', secret: 'oc-go-key', updatedAt: 1 } },
    });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['anthropic: not configured', 'opencode: configured, kind: api_key']);
  });

  it('prints both providers configured, in provider order, without any secret', async () => {
    const h = makeHarness({
      stored: {
        opencode: { kind: 'api_key', secret: 'oc-go-key', updatedAt: 1 },
        anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 },
      },
    });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual([
      'anthropic: configured, kind: oauth_token',
      'opencode: configured, kind: api_key',
    ]);
    expect(h.out.join('\n')).not.toContain(SECRET);
    expect(h.out.join('\n')).not.toContain('oc-go-key');
  });
});
