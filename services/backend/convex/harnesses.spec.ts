/**
 * harnesses.listModels — Claude serves the server-curated catalog; Codex is a
 * deprecated compatibility endpoint that returns no models (the daemon
 * discovers Codex models on the machine).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect, test } from 'vitest';

import { HARNESS_MODEL_CATALOG } from '../src/domain/entities/harness/model-catalog';
import { t } from '../test.setup';
import { api } from './_generated/api';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

test('listModels(claudeSdk) serves the catalog to an authenticated session', async () => {
  const { sessionId } = await createTestSession('harness-catalog-claude-sdk');
  const models = await t.query(api.harnesses.claudeSdk.listModels, { sessionId });
  expect(models).toEqual([...HARNESS_MODEL_CATALOG['claude-sdk']]);
});

test('listModels(codexSdk) still requires a session and returns no models', async () => {
  const { sessionId } = await createTestSession('harness-catalog-codex-sdk');
  await expect(t.query(api.harnesses.codexSdk.listModels, { sessionId })).resolves.toEqual([]);
});

test.each(['codexSdk', 'claudeSdk'] as const)(
  'listModels(%s) rejects without a valid session',
  async (endpoint) => {
    await expect(
      t.query(api.harnesses[endpoint].listModels, { sessionId: 'bogus-session' as SessionId })
    ).rejects.toThrow();
  }
);
