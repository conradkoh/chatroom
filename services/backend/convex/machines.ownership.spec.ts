/**
 * machines.getMachineOwnership — read-only ownership state for one machine id.
 *
 * The query returns a state only. It must never include the owner's name or
 * user id, because the caller needs the next action, not the owner identity.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { BACKEND_ERROR_CODES } from '../config/errorCodes';
import { t } from '../test.setup';
import { api } from './_generated/api';

async function createSession(id: string): Promise<SessionId> {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return id as SessionId;
}

async function registerMachine(sessionId: SessionId, machineId: string): Promise<void> {
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'ownership-host',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
}

describe('machines.getMachineOwnership', () => {
  test('returns owned for a machine the session registered', async () => {
    const sessionId = await createSession('ownership-owned');
    await registerMachine(sessionId, 'ownership-machine-owned');

    const result = await t.query(api.machines.getMachineOwnership, {
      sessionId,
      machineId: 'ownership-machine-owned',
    });

    expect(result).toEqual({ state: 'owned' });
  });

  test('returns owned_by_another_user and never the owner', async () => {
    const sessionA = await createSession('ownership-foreign-a');
    const sessionB = await createSession('ownership-foreign-b');
    await registerMachine(sessionA, 'ownership-machine-foreign');

    const result = await t.query(api.machines.getMachineOwnership, {
      sessionId: sessionB,
      machineId: 'ownership-machine-foreign',
    });

    expect(result).toEqual({ state: 'owned_by_another_user' });
    expect(Object.keys(result)).toEqual(['state']);
    expect(JSON.stringify(result)).not.toContain('ownership-foreign-a');
  });

  test('returns not_registered for an id with no row', async () => {
    const sessionId = await createSession('ownership-missing');

    const result = await t.query(api.machines.getMachineOwnership, {
      sessionId,
      machineId: 'ownership-machine-missing',
    });

    expect(result).toEqual({ state: 'not_registered' });
  });

  test('rejects an invalid session with NOT_AUTHENTICATED', async () => {
    await expect(
      t.query(api.machines.getMachineOwnership, {
        sessionId: 'not-a-real-session' as SessionId,
        machineId: 'ownership-machine-any',
      })
    ).rejects.toMatchObject({
      data: { code: BACKEND_ERROR_CODES.NOT_AUTHENTICATED },
    });
  });
});
