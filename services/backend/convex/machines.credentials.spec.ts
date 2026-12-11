import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import {
  createCliSessionFor,
  createTestSession,
  credentialRowsFor,
  machineRow,
  mintedMachine,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

describe('machines.createMachineCredential', () => {
  test('refuses a web session', async () => {
    const { sessionId } = await createTestSession('cred-mint-web');

    await expect(mintCredential(sessionId, 'cred-web-machine')).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
    expect(await credentialRowsFor('cred-web-machine')).toEqual([]);
  });

  test('refuses an inactive CLI session', async () => {
    const { userId } = await createTestSession('cred-mint-inactive');
    const { cliSessionId } = await createCliSessionFor(userId, 'inactive', false);

    await expect(mintCredential(cliSessionId, 'cred-inactive-machine')).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
  });

  test('refuses a machine credential', async () => {
    const { userId } = await createTestSession('cred-mint-delegation');
    const { cliSessionId } = await createCliSessionFor(userId, 'delegation');
    const { credential } = await mintCredential(cliSessionId, 'cred-delegation-machine');

    await expect(
      mintCredential(credential as SessionId, 'cred-delegation-machine')
    ).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
    expect(await credentialRowsFor('cred-delegation-machine')).toHaveLength(1);
  });

  test('returns one crm_ token and stores only its 64-character hash', async () => {
    const { userId } = await createTestSession('cred-mint-hash');
    const { cliSessionId, cliSessionDocId } = await createCliSessionFor(userId, 'hash');
    const machineId = 'cred-hash-machine';

    const { credential } = await mintCredential(cliSessionId, machineId);
    expect(credential).toMatch(/^crm_[A-Za-z0-9_-]{43}$/);

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(credential);
    expect(row.userId).toBe(userId);
    expect(row.delegatingCliSessionId).toBe(cliSessionDocId);
    expect(row.revokedAt).toBeUndefined();
  });

  test('a second mint revokes the first and the old token stops resolving', async () => {
    const { userId } = await createTestSession('cred-mint-second');
    const { cliSessionId } = await createCliSessionFor(userId, 'second');
    const machineId = 'cred-second-machine';

    const first = await mintCredential(cliSessionId, machineId);
    const second = await mintCredential(cliSessionId, machineId);

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(2);
    const revoked = rows.filter((row) => row.revokedAt !== undefined);
    expect(revoked).toHaveLength(1);
    expect(revoked[0]!.revokedReason).toBe('superseded');

    await expect(registerWithCredential(first.credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
    await expect(registerWithCredential(second.credential, machineId)).resolves.toMatchObject({
      machineId,
      isNew: true,
    });
  });

  test('refuses a mint while a purging tombstone exists', async () => {
    const { userId } = await createTestSession('cred-mint-tombstone');
    const { cliSessionId } = await createCliSessionFor(userId, 'tombstone');
    const machineId = 'cred-tombstone-machine';
    const now = Date.now();

    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineDeletions', {
        machineId,
        userId,
        initiatedBy: 'system',
        status: 'purging',
        requestedAt: now,
        updatedAt: now,
        batchCount: 0,
        restartCount: 0,
        deletedRowCount: 0,
        detachedWorkspaceCount: 0,
      })
    );

    await expect(mintCredential(cliSessionId, machineId)).rejects.toMatchObject({
      data: { code: 'MACHINE_DELETION_IN_PROGRESS' },
    });
    expect(await credentialRowsFor(machineId)).toEqual([]);
  });

  test('refuses a machineId longer than 128 characters', async () => {
    const { userId } = await createTestSession('cred-mint-long-id');
    const { cliSessionId } = await createCliSessionFor(userId, 'long-id');
    const machineId = 'm'.repeat(129);

    await expect(mintCredential(cliSessionId, machineId)).rejects.toMatchObject({
      data: { code: 'VALIDATION_ERROR' },
    });
    expect(await credentialRowsFor(machineId)).toEqual([]);
  });

  test("refuses another user's machineId and leaves its credential active", async () => {
    const { userId: ownerId } = await createTestSession('cred-mint-owner');
    const { userId: otherId } = await createTestSession('cred-mint-other');
    const machineId = 'cred-mint-owned-machine';
    const owner = await createCliSessionFor(ownerId, 'mint-owner');
    const other = await createCliSessionFor(otherId, 'mint-other');

    const { credential } = await mintCredential(owner.cliSessionId, machineId);
    await registerWithCredential(credential, machineId);

    await expect(mintCredential(other.cliSessionId, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHORIZED_MACHINE' },
    });

    // A failed mint must not supersede the owner's live credential.
    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt).toBeUndefined();
    await expect(
      t.mutation(api.machines.markDaemonOnline, {
        sessionId: credential as SessionId,
        machineId,
      })
    ).resolves.toEqual({ success: true });
  });
  test('refuses a mint while another user holds a live credential and no machine row', async () => {
    const { userId: ownerId } = await createTestSession('cred-live-owner');
    const { userId: otherId } = await createTestSession('cred-live-other');
    const machineId = 'cred-live-machine';
    const owner = await createCliSessionFor(ownerId, 'cred-live-owner');
    const other = await createCliSessionFor(otherId, 'cred-live-other');

    // The create→register window: a live credential exists before any machine row.
    const { credential } = await mintCredential(owner.cliSessionId, machineId);
    expect(await machineRow(machineId)).toBeNull();

    await expect(mintCredential(other.cliSessionId, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHORIZED_MACHINE' },
    });

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.userId).toBe(ownerId);
    expect(rows[0]!.revokedAt).toBeUndefined();
    await expect(registerWithCredential(credential, machineId)).resolves.toMatchObject({
      machineId,
      isNew: true,
    });
  });
});

describe('machine credential scope', () => {
  test('authenticates the six machine endpoints for its own id', async () => {
    const { machineId, credential } = await mintedMachine('cred-scope');
    const sessionId = credential as SessionId;

    await expect(registerWithCredential(credential, machineId)).resolves.toMatchObject({
      machineId,
      isNew: true,
    });
    await expect(
      t.mutation(api.machines.markDaemonOnline, { sessionId, machineId })
    ).resolves.toEqual({ success: true });
    await expect(
      t.mutation(api.machines.daemonHeartbeat, { sessionId, machineId })
    ).resolves.toMatchObject({ success: true });
    await expect(
      t.mutation(api.machines.refreshCapabilities, {
        sessionId,
        machineId,
        availableHarnesses: ['opencode-sdk'],
      })
    ).resolves.toBeDefined();

    const batchId = await t.run(async (ctx) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (!machine) throw new Error('machine row missing');
      const room = await ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: machine.userId,
      });
      const batch = await ctx.db.insert('chatroom_capabilities_refresh_batches', {
        chatroomId: room,
        userId: machine.userId,
        createdAt: Date.now(),
        expectedMachineCount: 1,
        finishedMachineCount: 0,
        aggregateStatus: 'pending',
      });
      await ctx.db.insert('chatroom_capabilities_refresh_machine_results', {
        batchId: batch,
        chatroomId: room,
        machineId,
        status: 'pending',
        createdAt: Date.now(),
      });
      return batch;
    });

    await expect(
      t.mutation(api.machines.reportCapabilitiesRefreshResult, {
        sessionId,
        batchId,
        machineId,
        status: 'completed',
      })
    ).resolves.toEqual({ ok: true, duplicate: false });

    await expect(
      t.mutation(api.machines.markDaemonOffline, { sessionId, machineId })
    ).resolves.toEqual({ success: true });
  });

  test('refuses another machine id and changes nothing', async () => {
    const { machineId, credential } = await mintedMachine('cred-wrong-id');
    await registerWithCredential(credential, machineId);
    const sessionId = credential as SessionId;

    await expect(
      t.mutation(api.machines.markDaemonOnline, { sessionId, machineId: 'other-machine' })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });
    await expect(
      t.mutation(api.machines.daemonHeartbeat, { sessionId, machineId: 'other-machine' })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });
    await expect(registerWithCredential(credential, 'other-machine')).rejects.toMatchObject({
      data: { code: 'NOT_AUTHORIZED_MACHINE' },
    });
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'other-machine'))
          .first()
      )
    ).toBeNull();
  });

  test('cannot reach chatrooms, workspace files, documents, inboxes or deletion', async () => {
    const { sessionId: webSessionId, machineId, credential } = await mintedMachine('cred-surface');
    const sessionId = credential as SessionId;
    await registerWithCredential(credential, machineId);
    const chatroomId = await t.mutation(api.chatrooms.create, { sessionId: webSessionId });

    await expect(t.query(api.chatrooms.listByUser, { sessionId })).resolves.toEqual([]);
    await expect(
      t.mutation(api.workspaceFiles.requestFileContent, {
        sessionId,
        machineId,
        workingDir: '/tmp',
        filePath: 'a.ts',
      })
    ).rejects.toThrow(/Authentication required/);
    await expect(t.query(api.documents.list, { sessionId, chatroomId })).rejects.toMatchObject({
      data: { code: 'AUTH_FAILED' },
    });
    const handoff = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      content: 'machine credential must not post',
      targetRole: 'builder',
    });
    expect(handoff.success).toBe(false);
    expect(handoff.error?.code).toBe('AUTH_FAILED');
    expect(handoff.messageId).toBeNull();
    await expect(
      t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    await expect(
      t.mutation(api.machineProjectRoots.add, { sessionId, machineId, path: '/tmp' })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    await expect(
      t.mutation(api.machines.deleteMachine, { sessionId, machineId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
  });

  test('refuses a credential whose machine row belongs to another user', async () => {
    const { sessionId: webSessionId, machineId, credential } = await mintedMachine('cred-swap');
    const { userId: otherId } = await createTestSession('cred-swap-other');
    await registerWithCredential(credential, machineId);

    // Move the row to another owner: a stale credential then points at a machine it
    // no longer owns, so it must not authorize a write.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (!row) throw new Error('machine row missing');
      await ctx.db.patch('chatroom_machines', row._id, { userId: otherId });
    });

    await expect(
      t.mutation(api.machines.markDaemonOnline, {
        sessionId: credential as SessionId,
        machineId,
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });

    const { machines } = await t.query(api.machines.getUserMachines, { sessionId: webSessionId });
    expect(machines.map((machine) => machine.machineId)).not.toContain(machineId);
  });

  test('a delete revokes the credential in the same transaction', async () => {
    const { sessionId: webSessionId, machineId, credential } = await mintedMachine('cred-delete');
    await registerWithCredential(credential, machineId);

    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId: webSessionId, machineId })
    ).resolves.toEqual({ status: 'deleted' });

    // The inline purge may already remove the rows; either way no active
    // credential survives the delete transaction.
    const active = (await credentialRowsFor(machineId)).filter(
      (row) => row.revokedAt === undefined
    );
    expect(active).toEqual([]);

    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
    await expect(
      t.mutation(api.machines.markDaemonOnline, {
        sessionId: credential as SessionId,
        machineId,
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
  });

  test('a repeat delete revokes a credential whose row is already gone', async () => {
    const { sessionId: webSessionId, machineId, credential } = await mintedMachine('cred-gone');

    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId: webSessionId, machineId })
    ).resolves.toEqual({ status: 'already_deleted' });

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedReason).toBe('machine-deleted');
    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
  });

  test('a delete with no machine row revokes only the caller credentials', async () => {
    const { userId: ownerId } = await createTestSession('cred-delete-scope-owner');
    const { sessionId: otherSession } = await createTestSession('cred-delete-scope-other');
    const machineId = 'cred-delete-scope-machine';
    const owner = await createCliSessionFor(ownerId, 'cred-delete-scope-owner');

    // Another user holds the only live credential; no machine row exists.
    const { credential } = await mintCredential(owner.cliSessionId, machineId);
    expect(await machineRow(machineId)).toBeNull();

    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId: otherSession, machineId })
    ).resolves.toEqual({ status: 'already_deleted' });

    const rows = await credentialRowsFor(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt).toBeUndefined();
    await expect(registerWithCredential(credential, machineId)).resolves.toMatchObject({
      machineId,
      isNew: true,
    });
  });
});

describe('cliAuth.revokeSession cascade', () => {
  test('revokes every credential it minted and leaves another session active', async () => {
    const { sessionId: webSessionId, userId } = await createTestSession('cred-cascade');
    const first = await createCliSessionFor(userId, 'cascade-a');
    const second = await createCliSessionFor(userId, 'cascade-b');

    const firstToken = await mintCredential(first.cliSessionId, 'cascade-a-machine');
    const secondToken = await mintCredential(second.cliSessionId, 'cascade-b-machine');

    await expect(
      t.mutation(api.cliAuth.revokeSession, {
        cliSessionId: first.cliSessionId,
        webSessionId,
      })
    ).resolves.toEqual({ success: true });

    const firstRows = await credentialRowsFor('cascade-a-machine');
    expect(firstRows[0]!.revokedReason).toBe('host-session-revoked');

    await expect(
      registerWithCredential(firstToken.credential, 'cascade-a-machine')
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    await expect(
      registerWithCredential(secondToken.credential, 'cascade-b-machine')
    ).resolves.toMatchObject({ machineId: 'cascade-b-machine', isNew: true });

    const secondRows = await credentialRowsFor('cascade-b-machine');
    expect(secondRows[0]!.revokedAt).toBeUndefined();
  });
});
