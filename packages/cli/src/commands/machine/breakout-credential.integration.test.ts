import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  breakoutCredentialSet,
  breakoutCredentialStatus,
  type BreakoutCredentialCommandDeps,
} from './breakout-credential.js';
import { buildBreakoutCapabilityReport } from '../../daemon/infrastructure/local/breakout/breakout-capability-report.js';
import { createFakeDockerCli } from '../../daemon/infrastructure/local/breakout/testing/fake-docker-cli.js';
import {
  readBreakoutCredentials,
  removeBreakoutCredential,
  writeBreakoutCredential,
} from '../../infrastructure/breakout/breakout-credential-store.js';

const CONVEX_URL = 'http://127.0.0.1:3210';
const ANTHROPIC = 'sk-ant-oat-round-trip';
const OPENCODE = 'oc-go-round-trip-secret';
const READY = { exitCode: 0, stdout: '29.4.0\tOrbStack' };

describe('breakout credential round trip (real store)', () => {
  let home: string;
  let syncPayloads: unknown[];
  let out: string[];
  let deps: BreakoutCredentialCommandDeps;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-credential-roundtrip-'));
    vi.stubEnv('HOME', home);
    syncPayloads = [];
    out = [];
    deps = {
      convexUrl: CONVEX_URL,
      readSecret: async () => OPENCODE,
      readAll: readBreakoutCredentials,
      write: writeBreakoutCredential,
      remove: removeBreakoutCredential,
      updateStatus: async (input) => {
        syncPayloads.push(input);
        return 'ok';
      },
      out: (line) => out.push(line),
      warn: () => undefined,
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('sets opencode, reports both providers, and sends only provider, configured and kind', async () => {
    await breakoutCredentialSet({ apiKey: false, provider: 'opencode' }, deps);

    out.length = 0;
    await breakoutCredentialStatus(deps);
    expect(out).toEqual(['anthropic: not configured', 'opencode: configured, kind: api_key']);

    const report = await buildBreakoutCapabilityReport({
      docker: createFakeDockerCli({ respond: () => READY }),
      convexUrl: CONVEX_URL,
    });
    expect(report).toEqual({
      docker: { state: 'ready', serverVersion: '29.4.0', operatingSystem: 'OrbStack' },
      claudeCredential: { configured: false },
      opencodeCredential: { configured: true, kind: 'api_key' },
    });
    expect(syncPayloads).toEqual([{ provider: 'opencode', configured: true, kind: 'api_key' }]);
    const sent = JSON.stringify({ syncPayloads, report });
    expect(sent).not.toContain(OPENCODE);
  });

  it('reads a legacy Claude token as anthropic and keeps it after removing opencode', async () => {
    const dir = join(home, '.chatroom', 'breakout');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dir, 'claude-credential.json'),
      JSON.stringify({
        version: 1,
        entries: {
          [CONVEX_URL]: { kind: 'oauth_token', secret: ANTHROPIC, updatedAt: 1 },
        },
      }),
      { mode: 0o600 }
    );
    await writeBreakoutCredential(CONVEX_URL, 'opencode', {
      kind: 'api_key',
      secret: OPENCODE,
    });

    await expect(readBreakoutCredentials(CONVEX_URL)).resolves.toMatchObject({
      anthropic: { kind: 'oauth_token', secret: ANTHROPIC },
      opencode: { kind: 'api_key', secret: OPENCODE },
    });

    await removeBreakoutCredential(CONVEX_URL, 'opencode');
    out.length = 0;
    await breakoutCredentialStatus(deps);
    expect(out).toEqual(['anthropic: configured, kind: oauth_token', 'opencode: not configured']);

    const report = await buildBreakoutCapabilityReport({
      docker: createFakeDockerCli({ respond: () => READY }),
      convexUrl: CONVEX_URL,
    });
    expect(report.claudeCredential).toEqual({ configured: true, kind: 'oauth_token' });
    expect(report).not.toHaveProperty('opencodeCredential');
  });
});
