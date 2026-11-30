import { describe, expect, it, vi } from 'vitest';

import { buildBreakoutCapabilityReport } from './breakout-capability-report.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';
import type { BreakoutCredentials } from '../../../../infrastructure/breakout/breakout-credential-store.js';

const CONVEX_URL = 'http://127.0.0.1:3210';
const READY = { exitCode: 0, stdout: '29.4.0\tOrbStack' };

describe('buildBreakoutCapabilityReport', () => {
  it('reports both providers from one credential read, without any secret', async () => {
    const docker = createFakeDockerCli({ respond: () => READY });
    const credentials: BreakoutCredentials = {
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-SECRET', updatedAt: 1 },
      opencode: { kind: 'api_key', secret: 'oc-go-SECRET', updatedAt: 1 },
    };
    const readCredentials = vi.fn().mockResolvedValue(credentials);

    const report = await buildBreakoutCapabilityReport({
      docker,
      convexUrl: CONVEX_URL,
      readCredentials,
    });

    expect(report).toEqual({
      docker: { state: 'ready', serverVersion: '29.4.0', operatingSystem: 'OrbStack' },
      claudeCredential: { configured: true, kind: 'oauth_token' },
      opencodeCredential: { configured: true, kind: 'api_key' },
    });
    expect(JSON.stringify(report)).not.toContain('SECRET');
    expect(readCredentials).toHaveBeenCalledTimes(1);
    expect(readCredentials).toHaveBeenCalledWith(CONVEX_URL);
  });

  it('omits opencodeCredential when only the legacy anthropic token exists', async () => {
    const docker = createFakeDockerCli({ respond: () => READY });
    const readCredentials = vi.fn().mockResolvedValue({
      anthropic: { kind: 'oauth_token', secret: 'sk-ant-oat-legacy', updatedAt: 1 },
    });

    const report = await buildBreakoutCapabilityReport({
      docker,
      convexUrl: CONVEX_URL,
      readCredentials,
    });

    expect(report.claudeCredential).toEqual({ configured: true, kind: 'oauth_token' });
    expect(report).not.toHaveProperty('opencodeCredential');
    expect(readCredentials).toHaveBeenCalledTimes(1);
    expect(readCredentials).toHaveBeenCalledWith(CONVEX_URL);
  });

  it('reports an unconfigured anthropic credential and no opencode credential when none is stored', async () => {
    const docker = createFakeDockerCli({ binaryPath: null });
    const readCredentials = vi.fn().mockResolvedValue({});

    const report = await buildBreakoutCapabilityReport({
      docker,
      convexUrl: CONVEX_URL,
      readCredentials,
    });

    expect(report).toEqual({
      docker: { state: 'not_installed' },
      claudeCredential: { configured: false },
    });
    expect(report).not.toHaveProperty('opencodeCredential');
    expect(readCredentials).toHaveBeenCalledTimes(1);
    expect(readCredentials).toHaveBeenCalledWith(CONVEX_URL);
  });
});
