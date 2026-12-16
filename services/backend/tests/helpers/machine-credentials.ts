/**
 * Shared test session fixtures.
 *
 * The historical machine-credential fixture was removed with the ephemeral
 * machine fleet. Keep the anonymous session helper in the same module path so
 * existing spec imports stay simple.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';

export async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId! };
}
