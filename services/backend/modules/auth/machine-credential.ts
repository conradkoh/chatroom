/**
 * Machine actor — the principal for endpoints that accept a machine credential.
 *
 * A machine credential is deliberately **not** a `SessionResolver`. The shared
 * `sessionId → userId` bundle must never see one, because most endpoints authorize
 * on the userId alone and a userId-resolving credential would reach chatrooms,
 * documents, messages, workspace files and deletion. This helper is imported by
 * the six allowlisted machine endpoints only.
 *
 * - `resolveMachineActor` — no machine-row check; returns `null` for an unknown
 *   session. `machines.register` uses it because it creates or patches the row and
 *   runs its own ownership and type guards.
 * - `requireMachineActor` — credential or session, plus the machine row proves the
 *   actor owns the requested id. Use for status, heartbeat and capability writes.
 *
 * Session actors keep today's behaviour exactly: `checkAccess` on the machine
 * resource with `owner` permission, which reads `chatroom_machines`.
 *
 * @see services/backend/src/domain/usecase/machine/machine-credential.ts
 */

import { ConvexError } from 'convex/values';

import { checkAccess } from './accessCheck';
import { BACKEND_ERROR_CODES } from '../../config/errorCodes';
import type { Id } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { getSession } from '../../convex/auth/session';
import { resolveMachineCredential } from '../../src/domain/usecase/machine/machine-credential';

/** Who is acting on a machine: a delegated credential or an ordinary session. */
export interface MachineActor {
  userId: Id<'users'>;
  machineId: string;
  kind: 'credential' | 'session';
}

function notAuthenticated(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.NOT_AUTHENTICATED,
    message: 'Not authenticated',
  });
}

function notAuthorizedForMachine(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE,
    message: 'Not authorized for this machine',
  });
}

export interface HostCliSession {
  userId: Id<'users'>;
  cliSessionDocId: Id<'cliSessions'>;
}

/**
 * Require an active host CLI session. This is the only principal that may mint a
 * machine credential, so delegation stays one level deep by construction: a
 * machine credential is not a `cliSessions` row and can never pass this check.
 */
export async function requireHostCliSession(
  ctx: QueryCtx | MutationCtx,
  sessionId: string
): Promise<HostCliSession> {
  const row = await ctx.db
    .query('cliSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first();
  if (!row?.isActive) throw notAuthenticated();
  return { userId: row.userId, cliSessionDocId: row._id };
}

/**
 * Resolve a credential or a session for `machineId`, without checking the machine
 * row. A credential that targets another machine id is refused.
 */
export async function resolveMachineActor(
  ctx: QueryCtx | MutationCtx,
  sessionId: string,
  machineId: string
): Promise<MachineActor | null> {
  const credential = await resolveMachineCredential(ctx, sessionId);
  if (credential) {
    if (credential.machineId !== machineId) throw notAuthorizedForMachine();
    return { userId: credential.userId, machineId, kind: 'credential' };
  }

  const auth = await getSession(ctx, sessionId);
  return auth ? { userId: auth.userId, machineId, kind: 'session' } : null;
}

/** The credential must still map to a row owned by the same user, so a stale row swap cannot act. */
async function assertCredentialOwnsMachineRow(
  ctx: QueryCtx | MutationCtx,
  actor: MachineActor
): Promise<void> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', actor.machineId))
    .first();
  if (!machine || machine.userId !== actor.userId) throw notAuthorizedForMachine();
}

/** Session actors keep today's `owner` access check, which reads `chatroom_machines`. */
async function assertSessionOwnsMachine(
  ctx: QueryCtx | MutationCtx,
  actor: MachineActor
): Promise<void> {
  const access = await checkAccess(ctx, {
    accessor: { type: 'user', id: actor.userId },
    resource: { type: 'machine', id: actor.machineId },
    permission: 'owner',
  });
  if (!access.ok) throw notAuthorizedForMachine();
}

/**
 * Require a credential or a session that owns `machineId`. Throws
 * `NOT_AUTHENTICATED` for an unknown or revoked actor and `NOT_AUTHORIZED_MACHINE`
 * for another id or another owner.
 */
export async function requireMachineActor(
  ctx: QueryCtx | MutationCtx,
  sessionId: string,
  machineId: string
): Promise<MachineActor> {
  const actor = await resolveMachineActor(ctx, sessionId, machineId);
  if (!actor) throw notAuthenticated();

  if (actor.kind === 'credential') await assertCredentialOwnsMachineRow(ctx, actor);
  else await assertSessionOwnsMachine(ctx, actor);

  return actor;
}
