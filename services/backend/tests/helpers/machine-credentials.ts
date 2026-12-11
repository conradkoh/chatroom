/**
 * Shared fixtures for the machine-credential and ephemeral-registration specs.
 *
 * One CLI session is the only mint authority, so most cases need three rows in
 * order: a web session (owner), a `cliSessions` row (delegator) and a credential.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';

export const FLEET_IMAGE = 'chatroom-ephemeral:1.166.0';

export async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId! };
}

export async function createCliSessionFor(
  userId: Id<'users'>,
  id: string,
  isActive = true
): Promise<{ cliSessionId: SessionId; cliSessionDocId: Id<'cliSessions'> }> {
  const cliSessionDocId = await t.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId: `cli-${id}`,
      userId,
      isActive,
      createdAt: Date.now(),
    })
  );
  return { cliSessionId: `cli-${id}` as SessionId, cliSessionDocId };
}

export function mintCredential(cliSessionId: SessionId, machineId: string) {
  return t.mutation(api.machines.createMachineCredential, {
    sessionId: cliSessionId,
    machineId,
  });
}

export async function credentialRowsFor(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineCredentials')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

export function registerWithCredential(
  credential: string,
  machineId: string,
  overrides: Partial<{ hostname: string; fleetImage: string; fleetCreatedAt: number }> = {}
) {
  return t.mutation(api.machines.register, {
    sessionId: credential as SessionId,
    machineId,
    hostname: 'ephemeral-a1b2c3',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
    fleetImage: FLEET_IMAGE,
    fleetCreatedAt: Date.now() - 60_000,
    ...overrides,
  });
}

/** A web session, a CLI session and one credential for `<label>-machine`. */
export async function mintedMachine(label: string) {
  const { sessionId, userId } = await createTestSession(label);
  const { cliSessionId } = await createCliSessionFor(userId, label);
  const machineId = `${label}-machine`;
  const { credential } = await mintCredential(cliSessionId, machineId);
  return { sessionId, userId, cliSessionId, machineId, credential };
}

export async function machineRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

export async function capabilityRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

export async function machineStatus(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineStatus')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

export async function latestTombstone(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineDeletions')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .order('desc')
      .first()
  );
}
