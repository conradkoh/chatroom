import { describe, expect, it } from 'vitest';

import { buildBreakoutCapabilityReport } from './breakout-capability-report.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const READY = { exitCode: 0, stdout: '29.4.0\tOrbStack' };

describe('buildBreakoutCapabilityReport', () => {
  it('reports the credential kind without any secret', async () => {
    const docker = createFakeDockerCli({ respond: () => READY });

    const report = await buildBreakoutCapabilityReport({
      docker,
      convexUrl: 'http://127.0.0.1:3210',
      readCredential: async () => ({
        kind: 'oauth_token',
        secret: 'sk-ant-oat-SECRET',
        updatedAt: 1,
      }),
    });

    expect(report).toEqual({
      docker: { state: 'ready', serverVersion: '29.4.0', operatingSystem: 'OrbStack' },
      claudeCredential: { configured: true, kind: 'oauth_token' },
    });
    expect(JSON.stringify(report)).not.toContain('SECRET');
  });

  it('reports an unconfigured credential when none is stored', async () => {
    const docker = createFakeDockerCli({ binaryPath: null });

    const report = await buildBreakoutCapabilityReport({
      docker,
      convexUrl: 'http://127.0.0.1:3210',
      readCredential: async () => null,
    });

    expect(report).toEqual({
      docker: { state: 'not_installed' },
      claudeCredential: { configured: false },
    });
  });
});
