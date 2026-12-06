/**
 * CLI daemons up to 1.160.4 send a `breakout` object to `machines.refreshCapabilities`.
 * Breakout rooms are removed, so the backend accepts that payload and ignores it. This spec
 * pins the compatibility window: a legacy daemon keeps refreshing its model catalog.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';

/** The payload a CLI 1.160.4 daemon sends. */
const LEGACY_BREAKOUT_REPORT = {
  docker: { state: 'ready', serverVersion: '27.3.1', operatingSystem: 'linux' },
  claudeCredential: { configured: true, kind: 'oauth_token' },
  opencodeCredential: { configured: false },
};

describe('machines.refreshCapabilities: legacy breakout payload', () => {
  test('accepts the payload and returns the persisted model counts', async () => {
    const sessionId = 'legacy-refresh-machine' as SessionId;
    const login = await t.mutation(api.auth.loginAnon, { sessionId });
    expect(login.success).toBe(true);

    await t.mutation(api.machines.register, {
      sessionId,
      machineId: 'legacy-refresh-host',
      hostname: 'legacy-refresh-host',
      os: 'linux',
      availableHarnesses: ['claude-sdk'],
      availableModels: { 'claude-sdk': ['anthropic/claude-sonnet-5-5'] },
    });

    const result = await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId: 'legacy-refresh-host',
      availableHarnesses: ['claude-sdk'],
      harnessVersions: {},
      availableModels: { 'claude-sdk': ['anthropic/claude-sonnet-5-5', 'anthropic/claude-opus-5'] },
      breakout: LEGACY_BREAKOUT_REPORT,
    });

    expect(result.modelCounts).toEqual({ 'claude-sdk': 2 });
  });
});
