/**
 * cliAuth.revokeOwnSession — the CLI logout contract.
 *
 * The command holds only the CLI session id, so logout must revoke that row
 * without a web session. The call is idempotent.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import { createTestSession } from '../tests/helpers/machine-credentials';

async function createCliSessionFor(userId: Id<'users'>, id: string) {
  const cliSessionDocId = await t.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId: `cli-${id}`,
      userId,
      isActive: true,
      createdAt: Date.now(),
    })
  );
  return { cliSessionId: `cli-${id}` as SessionId, cliSessionDocId };
}

describe('cliAuth.revokeOwnSession', () => {
  test('revokes the calling session and makes it invalid', async () => {
    const { userId } = await createTestSession('self-revoke-main');
    const { cliSessionId } = await createCliSessionFor(userId, 'self-revoke-main');

    await expect(
      t.mutation(api.cliAuth.revokeOwnSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ success: true, revoked: true });

    await expect(
      t.query(api.cliAuth.validateSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ valid: false, reason: 'Session revoked' });
    await expect(t.mutation(api.cliAuth.touchSession, { sessionId: cliSessionId })).resolves.toBe(
      false
    );
  });

  test('is idempotent for an already revoked or unknown session', async () => {
    const { userId } = await createTestSession('self-revoke-idempotent');
    const { cliSessionId } = await createCliSessionFor(userId, 'self-revoke-idempotent');

    await expect(
      t.mutation(api.cliAuth.revokeOwnSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ success: true, revoked: true });
    await expect(
      t.mutation(api.cliAuth.revokeOwnSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ success: true, revoked: false });
    await expect(
      t.mutation(api.cliAuth.revokeOwnSession, { sessionId: 'cli-never-issued' })
    ).resolves.toEqual({ success: true, revoked: false });
  });

  test('leaves another session of the same user and another user active', async () => {
    const { userId } = await createTestSession('self-revoke-scope');
    const { userId: otherUserId } = await createTestSession('self-revoke-other');
    const target = await createCliSessionFor(userId, 'self-revoke-scope');
    const sibling = await createCliSessionFor(userId, 'self-revoke-sibling');
    const foreign = await createCliSessionFor(otherUserId, 'self-revoke-foreign');

    await t.mutation(api.cliAuth.revokeOwnSession, { sessionId: target.cliSessionId });

    await expect(
      t.query(api.cliAuth.validateSession, { sessionId: sibling.cliSessionId })
    ).resolves.toMatchObject({ valid: true });
    await expect(
      t.query(api.cliAuth.validateSession, { sessionId: foreign.cliSessionId })
    ).resolves.toMatchObject({ valid: true });
  });
});
