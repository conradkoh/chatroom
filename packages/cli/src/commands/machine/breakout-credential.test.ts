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
import { ReadSecretError } from '../../utils/read-secret.js';

const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const SECRET = 'sk-ant-oat-abc';

interface HarnessOverrides {
  secret?: string;
  stored?: BreakoutCredentials;
  sync?: CredentialSyncResult;
  readSecret?: (options: { timeoutMs: number }) => Promise<string>;
  write?: BreakoutCredentialCommandDeps['write'];
  remove?: BreakoutCredentialCommandDeps['remove'];
  readAll?: BreakoutCredentialCommandDeps['readAll'];
  updateStatus?: BreakoutCredentialCommandDeps['updateStatus'];
}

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
function makeHarness(overrides: HarnessOverrides = {}): Harness {
  const out: string[] = [];
  const warn: string[] = [];
  const readSecret = vi.fn(overrides.readSecret ?? (async () => overrides.secret ?? SECRET));
  const write = vi.fn(overrides.write ?? (async () => undefined));
  const remove = vi.fn(overrides.remove ?? (async () => true));
  const updateStatus = vi.fn(overrides.updateStatus ?? (async () => overrides.sync ?? 'ok'));
  const readAll = vi.fn(overrides.readAll ?? (async () => overrides.stored ?? {}));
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

async function capture(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => error);
}

describe('breakoutCredentialSet', () => {
  it('stores an anthropic OAuth token by default and tells the backend only provider, configured and kind', async () => {
    const h = makeHarness();

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.readSecret).toHaveBeenCalledWith({ timeoutMs: 600_000 });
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
    expect(JSON.stringify(h.updateStatus.mock.calls)).not.toContain(SECRET);
  });

  it('forwards an explicit input timeout in milliseconds', async () => {
    const h = makeHarness();

    await breakoutCredentialSet({ apiKey: false, inputTimeoutSeconds: 45 }, h.deps);

    expect(h.readSecret).toHaveBeenCalledWith({ timeoutMs: 45_000 });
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

    const error = await breakoutCredentialSet(
      { apiKey: true, provider: 'opencode', inputTimeoutSeconds: 0 },
      h.deps
    ).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER_OPTION');
    expect(h.readSecret).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('refuses an unknown provider before reading any secret', async () => {
    const h = makeHarness();

    const error = await breakoutCredentialSet(
      { apiKey: false, provider: 'openai', inputTimeoutSeconds: 0 },
      h.deps
    ).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER');
    expect(h.readSecret).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 86_401])(
    'refuses an input timeout of %s before reading or writing',
    async (inputTimeoutSeconds) => {
      const h = makeHarness();

      const error = await breakoutCredentialSet(
        { apiKey: false, inputTimeoutSeconds },
        h.deps
      ).catch((e) => e);

      expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
      expect(error.code).toBe('INVALID_INPUT_TIMEOUT');
      expect(error.exitCode).toBe(1);
      expect(error.message).toBe(
        '--input-timeout-seconds must be an integer from 1 to 86400. Retry with --input-timeout-seconds 600.'
      );
      expect(h.readSecret).not.toHaveBeenCalled();
      expect(h.write).not.toHaveBeenCalled();
      expect(h.updateStatus).not.toHaveBeenCalled();
    }
  );

  it('maps cancellation to an exit-130 error without storing or syncing', async () => {
    const h = makeHarness({
      readSecret: async () => {
        throw new ReadSecretError('CANCELLED', 'Credential input cancelled.');
      },
    });

    const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INPUT_CANCELLED');
    expect(error.exitCode).toBe(130);
    expect(error.message).toBe(
      'Credential input cancelled. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic'
    );
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('names --api-key in the cancellation retry command for anthropic API keys', async () => {
    const h = makeHarness({
      readSecret: async () => {
        throw new ReadSecretError('CANCELLED', 'Credential input cancelled.');
      },
    });

    const error = await breakoutCredentialSet({ apiKey: true }, h.deps).catch((e) => e);

    expect(error.code).toBe('INPUT_CANCELLED');
    expect(error.message).toContain(
      'Retry: chatroom machine breakout-credential set --provider anthropic --api-key'
    );
  });

  it('maps an input timeout to the default-600 guidance', async () => {
    const h = makeHarness({
      readSecret: async () => {
        throw new ReadSecretError('TIMED_OUT', 'Credential input timed out after 600 seconds.');
      },
    });

    const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

    expect(error.code).toBe('INPUT_TIMED_OUT');
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      'Credential input timed out after 600 seconds. Nothing was stored. Complete token setup, then retry: chatroom machine breakout-credential set --provider anthropic. For more time, add --input-timeout-seconds with a larger value (maximum 86400).'
    );
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('names the configured seconds and provider in the timeout guidance', async () => {
    const h = makeHarness({
      readSecret: async () => {
        throw new ReadSecretError('TIMED_OUT', 'timed out');
      },
    });

    const error = await breakoutCredentialSet(
      { apiKey: false, provider: 'opencode', inputTimeoutSeconds: 5 },
      h.deps
    ).catch((e) => e);

    expect(error.message).toContain('timed out after 5 seconds');
    expect(error.message).toContain(
      'retry: chatroom machine breakout-credential set --provider opencode.'
    );
  });

  it('maps a read failure to actionable pipe-or-terminal guidance', async () => {
    const h = makeHarness({
      readSecret: async () => {
        throw new ReadSecretError('READ_FAILED', 'Could not read credential input.');
      },
    });

    const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

    expect(error.code).toBe('INPUT_READ_FAILED');
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      'Could not read credential input. Nothing was stored. Pipe the credential to chatroom machine breakout-credential set --provider anthropic or run it in a terminal.'
    );
    expect(h.write).not.toHaveBeenCalled();
  });

  it('propagates an unknown reader error unchanged', async () => {
    const unknown = new Error('unexpected reader failure');
    const h = makeHarness({
      readSecret: async () => {
        throw unknown;
      },
    });

    await expect(breakoutCredentialSet({ apiKey: false }, h.deps)).rejects.toBe(unknown);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it.each([
    'sk-ant-oat-a b',
    'sk-ant-oat-a\nb',
    'sk-ant-oat-a\tb',
    'sk-ant-oat-a\u0000b',
    'sk-ant-oat-a\u007fb',
    'sk-ant-oat-a\u0085b',
    '\u001b[200~sk-ant-oat-paste\u001b[201~',
  ])(
    'refuses a secret containing unsafe content (%j) before any write or status call',
    async (secret) => {
      const h = makeHarness({ secret });

      const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

      expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
      expect(error.code).toBe('INVALID_CREDENTIAL');
      expect(error.exitCode).toBe(1);
      expect(error.message).toBe(
        'Credential contains whitespace or control characters, including terminal paste markers. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic and paste only the credential, without escape sequences or extra lines.'
      );
      expect(h.write).not.toHaveBeenCalled();
      expect(h.updateStatus).not.toHaveBeenCalled();
    }
  );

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
    expect(h.updateStatus).toHaveBeenCalledOnce();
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
    expect(h.warn.join('\n')).toContain('The credential is stored locally');
  });

  it('prints the sync failure message when the backend update fails', async () => {
    const h = makeHarness({ sync: { failed: 'network down' } });

    const error = await breakoutCredentialSet({ apiKey: false }, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('STATUS_SYNC_FAILED');
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      'Backend credential status was not confirmed (network down). The credential is stored locally; breakout availability may still show the previous status. Check your connection, then retry: chatroom machine breakout-credential set --provider anthropic (provide the credential again).'
    );
    expect(h.out).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.warn).toEqual([]);
  });

  it('prints local confirmation before a pending sync settles', async () => {
    let releaseSync: (result: CredentialSyncResult) => void = () => undefined;
    const h = makeHarness({
      updateStatus: () =>
        new Promise<CredentialSyncResult>((resolve) => {
          releaseSync = resolve;
        }),
    });

    const pending = breakoutCredentialSet({ apiKey: false }, h.deps);
    await vi.waitFor(() => expect(h.updateStatus).toHaveBeenCalledOnce());

    expect(h.out).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseSync('ok');
    await pending;
  });

  it('prints no success and makes no status call when the local write fails', async () => {
    const writeError = new Error('disk full');
    const h = makeHarness({
      write: async () => {
        throw writeError;
      },
    });

    await expect(breakoutCredentialSet({ apiKey: false }, h.deps)).rejects.toBe(writeError);

    expect(h.out).toEqual([]);
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('never includes the secret in output or the backend status payload', async () => {
    const secret = 'sk-ant-oat-very-secret-value';
    const h = makeHarness({ secret });

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect([...h.out, ...h.warn].join('\n')).not.toContain(secret);
    expect(JSON.stringify(h.updateStatus.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(h.readSecret.mock.calls)).not.toContain(secret);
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
    expect(h.readSecret).not.toHaveBeenCalled();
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

    const error = await breakoutCredentialRemove({}, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('STATUS_SYNC_FAILED');
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      'Backend credential status was not confirmed (timeout). The local removal is complete; breakout availability may still show the previous status. Check your connection, then retry: chatroom machine breakout-credential remove --provider anthropic.'
    );
    expect(h.remove).toHaveBeenCalledOnce();
    expect(h.out).toContain('anthropic: not configured');
    expect(h.warn).toEqual([]);
  });

  it.each([
    ['unregistered', 'not registered for'],
    ['unauthenticated', 'Not authenticated for'],
  ] as const)('still resolves with a truthful hint when removal sync is %s', async (sync, hint) => {
    const h = makeHarness({ sync });

    await breakoutCredentialRemove({}, h.deps);

    expect(h.out).toContain('✅ anthropic credential removed for breakout rooms');
    expect(h.warn.join('\n')).toContain(hint);
    expect(h.warn.join('\n')).toContain('The local removal is complete');
  });

  it('prints local removal, effective legacy status and warning before sync settles', async () => {
    let releaseSync: (result: CredentialSyncResult) => void = () => undefined;
    const h = makeHarness({
      stored: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
      updateStatus: () =>
        new Promise<CredentialSyncResult>((resolve) => {
          releaseSync = resolve;
        }),
    });

    const pending = breakoutCredentialRemove({}, h.deps);
    await vi.waitFor(() => expect(h.updateStatus).toHaveBeenCalledOnce());

    expect(h.out).toContain('✅ anthropic credential removed for breakout rooms');
    expect(h.out).toContain('anthropic: configured, kind: oauth_token');
    expect(h.warn.join('\n')).toContain('legacy Claude credential');
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseSync('ok');
    await pending;
  });

  it('prints no success and makes no status call when removal fails', async () => {
    const removeError = new Error('cannot remove');
    const h = makeHarness({
      remove: async () => {
        throw removeError;
      },
    });

    await expect(breakoutCredentialRemove({}, h.deps)).rejects.toBe(removeError);

    expect(h.out).toEqual([]);
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('prints no success and makes no status call when the effective reread fails', async () => {
    const readError = new Error('cannot read');
    const h = makeHarness({
      readAll: async () => {
        throw readError;
      },
    });

    await expect(breakoutCredentialRemove({}, h.deps)).rejects.toBe(readError);

    expect(h.out).toEqual([]);
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('refuses an unknown provider without removing anything', async () => {
    const h = makeHarness();

    const error = await breakoutCredentialRemove({ provider: 'openai' }, h.deps).catch((e) => e);

    expect(error).toBeInstanceOf(BreakoutCredentialCommandError);
    expect(error.code).toBe('INVALID_PROVIDER');
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('does not read or send a secret during removal', async () => {
    const h = makeHarness({
      stored: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
    });

    await breakoutCredentialRemove({}, h.deps);

    expect(h.readSecret).not.toHaveBeenCalled();
    expect(JSON.stringify(h.updateStatus.mock.calls)).not.toContain(SECRET);
  });
});

describe('breakoutCredentialStatus', () => {
  it('prints both providers as not configured when nothing is stored', async () => {
    const h = makeHarness({ stored: {} });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['anthropic: not configured', 'opencode: not configured']);
    expect(h.readAll).toHaveBeenCalledOnce();
    expect(h.readSecret).not.toHaveBeenCalled();
    expect(h.updateStatus).not.toHaveBeenCalled();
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
    expect(h.readAll).toHaveBeenCalledOnce();
  });
});

describe('breakoutCredentialSet validation precedence', () => {
  it('checks the provider before the input timeout', async () => {
    const h = makeHarness();

    const error = await capture(
      breakoutCredentialSet({ apiKey: false, provider: 'openai', inputTimeoutSeconds: 0 }, h.deps)
    );

    expect((error as BreakoutCredentialCommandError).code).toBe('INVALID_PROVIDER');
  });

  it('checks provider options before the input timeout', async () => {
    const h = makeHarness();

    const error = await capture(
      breakoutCredentialSet({ apiKey: true, provider: 'opencode', inputTimeoutSeconds: 0 }, h.deps)
    );

    expect((error as BreakoutCredentialCommandError).code).toBe('INVALID_PROVIDER_OPTION');
  });
});
