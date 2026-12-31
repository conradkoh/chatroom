/**
 * machines.register — rejects cross-user reuse of the same machineId.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect, test } from 'vitest';

import { BACKEND_ERROR_CODES } from '../config/errorCodes';
import { t } from '../test.setup';
import { api } from './_generated/api';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

test('register rejects when machineId is already owned by another user', async () => {
  const { sessionId: sessionA } = await createTestSession('register-cross-user-a');
  const { sessionId: sessionB } = await createTestSession('register-cross-user-b');

  const machineId = 'shared-machine-id-cross-user';

  await t.mutation(api.machines.register, {
    sessionId: sessionA,
    machineId,
    hostname: 'host-a',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });

  const rejection = t.mutation(api.machines.register, {
    sessionId: sessionB,
    machineId,
    hostname: 'host-b',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });

  await expect(rejection).rejects.toMatchObject({
    data: {
      code: BACKEND_ERROR_CODES.MACHINE_OWNED_BY_ANOTHER_USER,
      message: expect.stringContaining('chatroom machine reset'),
    },
  });
  await expect(rejection).rejects.toMatchObject({
    data: {
      message: expect.stringContaining('chatroom machine daemon start --owner-user-id '),
    },
  });
  await expect(rejection).rejects.not.toMatchObject({
    data: {
      message: expect.stringContaining('chatroom machine register'),
    },
  });

  const rows = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect()
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.hostname).toBe('host-a');
});

test('register allows same user to re-register with updated hostname', async () => {
  const { sessionId } = await createTestSession('register-same-user-rename');
  const machineId = 'same-user-machine-rename';

  const first = await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'laptop-a',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  expect(first.isNew).toBe(true);

  const second = await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'laptop-b',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  expect(second.isNew).toBe(false);
});
