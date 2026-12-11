/**
 * cliAuth.revokeOwnSession — the CLI logout contract.
 *
 * The command holds only the CLI session id, so logout must revoke that row and
 * the credentials it delegated without a web session. The call is idempotent.
 */

import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import {
  createCliSessionFor,
  createTestSession,
  credentialRowsFor,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

describe('cliAuth.revokeOwnSession', () => {
  test('revokes the calling session and every credential it minted', async () => {
    const { userId } = await createTestSession('self-revoke-main');
    const { cliSessionId } = await createCliSessionFor(userId, 'self-revoke-main');
    const machineId = 'self-revoke-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);

    await expect(
      t.mutation(api.cliAuth.revokeOwnSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ success: true, revoked: true });

    await expect(
      t.query(api.cliAuth.validateSession, { sessionId: cliSessionId })
    ).resolves.toEqual({ valid: false, reason: 'Session revoked' });
    await expect(t.mutation(api.cliAuth.touchSession, { sessionId: cliSessionId })).resolves.toBe(
      false
    );

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt).toBeDefined();
    expect(rows[0]!.revokedReason).toBe('host-session-revoked');
    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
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
