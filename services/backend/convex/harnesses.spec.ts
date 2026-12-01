/**
 * harnesses.listModels — authenticated catalog endpoints.
 *
 * Claude serves the authoritative server catalog. Codex serves the frozen
 * compatibility / cold fallback; live Codex availability is discovered by the
 * daemon from its bundled runtime, so this endpoint is not a live enumeration.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import { CODEX_MODEL_VARIANT_COMBINATIONS } from '../src/domain/entities/harness/codex-sdk.model-variants';
import { HARNESS_MODEL_CATALOG } from '../src/domain/entities/harness/model-catalog';
import {
  decodeModelVariant,
  validateModelVariantParams,
} from '../src/domain/entities/harness/model-variant';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

test('claudeSdk.listModels serves the authoritative server catalog', async () => {
  const { sessionId } = await createTestSession('harness-catalog-claude');
  const models = await t.query(api.harnesses.claudeSdk.listModels, { sessionId });
  expect(models).toEqual([...HARNESS_MODEL_CATALOG['claude-sdk']]);
});

test('codexSdk.listModels serves the frozen compatibility fallback', async () => {
  const { sessionId } = await createTestSession('harness-catalog-codex');
  const models = await t.query(api.harnesses.codexSdk.listModels, { sessionId });
  expect(models).toEqual([...HARNESS_MODEL_CATALOG['codex-sdk']]);
});

test('the Codex fallback stays nonempty, provider-prefixed and grammar/schema valid', async () => {
  const { sessionId } = await createTestSession('harness-catalog-codex-shape');
  const models = await t.query(api.harnesses.codexSdk.listModels, { sessionId });

  expect(models.length).toBeGreaterThan(0);
  for (const entry of models) {
    expect(entry.startsWith('openai/')).toBe(true);
    const decoded = decodeModelVariant(entry);
    expect(() =>
      validateModelVariantParams(decoded, CODEX_MODEL_VARIANT_COMBINATIONS)
    ).not.toThrow();
  }
});

test.each(['codexSdk', 'claudeSdk'] as const)(
  'listModels(%s) rejects without a valid session',
  async (endpoint) => {
    await expect(
      t.query(api.harnesses[endpoint].listModels, { sessionId: 'bogus-session' as SessionId })
    ).rejects.toThrow();
  }
);
