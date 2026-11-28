import { describe, expect, it, vi } from 'vitest';

import {
  BreakoutCredentialCommandError,
  breakoutCredentialRemove,
  breakoutCredentialSet,
  breakoutCredentialStatus,
  type BreakoutCredentialCommandDeps,
  type CredentialSyncResult,
} from './breakout-credential.js';

const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const SECRET = 'sk-ant-oat-abc';

interface Harness {
  deps: BreakoutCredentialCommandDeps;
  out: string[];
  warn: string[];
  write: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  updateStatus: ReturnType<typeof vi.fn>;
}

/** Injected ports with captured output. Only the ports are faked, never internals. */
function makeHarness(
  overrides: {
    secret?: string;
    stored?: { kind: 'oauth_token' | 'api_key'; secret: string; updatedAt: number } | null;
    sync?: CredentialSyncResult;
  } = {}
): Harness {
  const out: string[] = [];
  const warn: string[] = [];
  const write = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn().mockResolvedValue(true);
  const updateStatus = vi.fn().mockResolvedValue(overrides.sync ?? 'ok');
  const deps: BreakoutCredentialCommandDeps = {
    convexUrl: CONVEX_URL,
    readSecret: vi.fn().mockResolvedValue(overrides.secret ?? SECRET),
    read: vi.fn().mockResolvedValue(overrides.stored ?? null),
    write,
    remove,
    updateStatus,
    out: (line) => out.push(line),
    warn: (line) => warn.push(line),
  };
  return { deps, out, warn, write, remove, updateStatus };
}

describe('breakoutCredentialSet', () => {
  it('stores an OAuth token and tells the backend only configured and kind', async () => {
    const h = makeHarness();

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, { kind: 'oauth_token', secret: SECRET });
    expect(h.updateStatus).toHaveBeenCalledWith({ configured: true, kind: 'oauth_token' });
    expect(h.out).toContain('✅ Claude credential stored for breakout rooms (kind: oauth_token)');
    expect([...h.out, ...h.warn].join('\n')).not.toContain(SECRET);
  });

  it('stores an API key when --api-key is set', async () => {
    const h = makeHarness({ secret: 'sk-ant-api-abc' });

    await breakoutCredentialSet({ apiKey: true }, h.deps);

    expect(h.write).toHaveBeenCalledWith(CONVEX_URL, {
      kind: 'api_key',
      secret: 'sk-ant-api-abc',
    });
    expect(h.updateStatus).toHaveBeenCalledWith({ configured: true, kind: 'api_key' });
  });

  it('warns on a prefix mismatch but still stores the value', async () => {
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

    expect(h.out).toContain('✅ Claude credential stored for breakout rooms (kind: oauth_token)');
    expect(h.warn.join('\n')).toContain(hint);
  });

  it('prints the sync failure message when the backend update fails', async () => {
    const h = makeHarness({ sync: { failed: 'network down' } });

    await breakoutCredentialSet({ apiKey: false }, h.deps);

    expect(h.out).toContain('✅ Claude credential stored for breakout rooms (kind: oauth_token)');
    expect(h.warn.join('\n')).toContain('network down');
  });
});

describe('breakoutCredentialRemove', () => {
  it('deletes the local entry and reports configured: false', async () => {
    const h = makeHarness();

    await breakoutCredentialRemove(h.deps);

    expect(h.remove).toHaveBeenCalledWith(CONVEX_URL);
    expect(h.updateStatus).toHaveBeenCalledWith({ configured: false });
    expect(h.out).toContain('configured: false');
  });

  it('keeps the local removal when the backend update fails', async () => {
    const h = makeHarness({ sync: { failed: 'timeout' } });

    await breakoutCredentialRemove(h.deps);

    expect(h.remove).toHaveBeenCalledOnce();
    expect(h.out).toContain('configured: false');
    expect(h.warn.join('\n')).toContain('timeout');
  });
});

describe('breakoutCredentialStatus', () => {
  it('reports the kind when a credential is stored, never the secret', async () => {
    const h = makeHarness({
      stored: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 },
    });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['configured: yes, kind: oauth_token']);
    expect(h.out.join('\n')).not.toContain(SECRET);
  });

  it('reports configured: no when nothing is stored', async () => {
    const h = makeHarness({ stored: null });

    await breakoutCredentialStatus(h.deps);

    expect(h.out).toEqual(['configured: no']);
  });
});
