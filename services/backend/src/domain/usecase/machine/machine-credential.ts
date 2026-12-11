/**
 * Machine credential — mint, resolve, revoke and cascade.
 *
 * A machine credential is a bearer value minted by a host CLI session for one
 * ephemeral machine. It is *not* a session: it lives in its own table and is
 * resolved by a dedicated helper (`modules/auth/machine-credential.ts`), so the
 * shared `sessionId → userId` resolvers never see it. A credential therefore
 * cannot reach chatrooms, documents, messages, workspace files or deletion.
 *
 * Invariants:
 *
 * - Raw values are `crm_` + 43 base64url characters from 32 random bytes. Only the
 *   SHA-256 hex digest is stored; the raw value is returned once and never again.
 * - At most one active credential exists per `machineId`. A mint revokes the
 *   earlier active row first, so a retried create leaves one usable token.
 * - A mint refuses a machine id that another user owns, so it cannot revoke that
 *   owner's live credential (cross-tenant denial of service).
 * - Revocation is a patch (`revokedAt`, `revokedReason`), never a delete, so a
 *   repeat revoke is idempotent and the reason is auditable. The machine purge
 *   removes the rows later through `MACHINE_SCOPED_TABLES`.
 * - Revoked rows never resolve, even if a caller presents the raw value.
 *
 * @see memory/architecture/machine-management.md
 */

import { ConvexError } from 'convex/values';

import { latestMachineDeletion } from './latest-deletion';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isValidMachineId, MAX_MACHINE_ID_LENGTH } from '../../entities/machine';
import type { MachineCredentialRevocationReason } from '../../entities/machine-credential';
import { sha256Hex } from '../../entities/sha256';

/** Prefix every machine credential carries, so a session id can never be mistaken for one. */
const MACHINE_CREDENTIAL_PREFIX = 'crm_';

/** Random bytes behind one credential. 32 bytes encode to 43 base64url characters. */
const MACHINE_CREDENTIAL_BYTES = 32;

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** The minimal identity a resolved credential carries. */
export interface MachineCredential {
  userId: Id<'users'>;
  machineId: string;
  credentialId: Id<'chatroom_machineCredentials'>;
}

export interface MintMachineCredentialInput {
  userId: Id<'users'>;
  machineId: string;
  /** The host `cliSessions` row that delegated the credential. */
  cliSessionDocId: Id<'cliSessions'>;
}

/** True when a bearer value has the machine-credential shape. */
export function isMachineCredentialToken(raw: string): boolean {
  return raw.startsWith(MACHINE_CREDENTIAL_PREFIX);
}

/**
 * Base64url without padding. Written by hand because the Convex runtime has no
 * `Buffer` and `btoa` is not guaranteed. Padding bytes are emitted and trimmed,
 * so the loop has one shape for every input length.
 */
// fallow-ignore-next-line complexity
function base64UrlEncode(bytes: Uint8Array): string {
  const padding = (3 - (bytes.length % 3)) % 3;
  let out = '';
  for (let i = 0; i < bytes.length + padding; i += 3) {
    const triple = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64URL_ALPHABET[(triple >> 18) & 63];
    out += BASE64URL_ALPHABET[(triple >> 12) & 63];
    out += BASE64URL_ALPHABET[(triple >> 6) & 63];
    out += BASE64URL_ALPHABET[triple & 63];
  }
  return out.slice(0, Math.ceil((bytes.length * 8) / 6));
}

/** `crm_` + 43 base64url characters. The only place that knows the token shape. */
function generateMachineCredential(): string {
  const bytes = new Uint8Array(MACHINE_CREDENTIAL_BYTES);
  crypto.getRandomValues(bytes);
  return `${MACHINE_CREDENTIAL_PREFIX}${base64UrlEncode(bytes)}`;
}

/** SHA-256 hex of a raw credential. This is the only stored form. */
function hashMachineCredential(raw: string): Promise<string> {
  return sha256Hex(raw);
}

function invalidMachineId(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
    message: `machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`,
  });
}

function notAuthorizedForMachine(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE,
    message: 'Not authorized for this machine',
  });
}

function assertMachineId(machineId: string): void {
  if (!isValidMachineId(machineId)) {
    throw invalidMachineId();
  }
}

/**
 * Resolve a raw credential to its owner and machine. Returns `null` for an
 * unknown, malformed or revoked value. The prefix check keeps the hash and the
 * indexed read off the hot path for every ordinary session call.
 */
export async function resolveMachineCredential(
  ctx: QueryCtx | MutationCtx,
  raw: string
): Promise<MachineCredential | null> {
  if (!isMachineCredentialToken(raw)) return null;

  const tokenHash = await hashMachineCredential(raw);
  const row = await ctx.db
    .query('chatroom_machineCredentials')
    .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
    .first();
  if (!row || row.revokedAt !== undefined) return null;

  return { userId: row.userId, machineId: row.machineId, credentialId: row._id };
}

/** Revoke every active credential for one machine id. Returns the number revoked. */
export async function revokeMachineCredentials(
  ctx: MutationCtx,
  machineId: string,
  reason: MachineCredentialRevocationReason
): Promise<number> {
  const rows = await ctx.db
    .query('chatroom_machineCredentials')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .collect();

  return revokeRows(ctx, rows, reason);
}

/**
 * Revoke every active credential for one machine id owned by `userId`. The
 * missing-row delete path uses this so a caller cannot revoke a foreign token.
 */
export async function revokeMachineCredentialsForUser(
  ctx: MutationCtx,
  machineId: string,
  userId: Id<'users'>,
  reason: MachineCredentialRevocationReason
): Promise<number> {
  const rows = await ctx.db
    .query('chatroom_machineCredentials')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .collect();

  return revokeRows(
    ctx,
    rows.filter((row) => row.userId === userId),
    reason
  );
}

/**
 * Revoke every active credential minted by one host CLI session. Bounded by the
 * number of machines that session created; the caller documents the bound.
 */
export async function revokeCredentialsForCliSession(
  ctx: MutationCtx,
  cliSessionDocId: Id<'cliSessions'>,
  reason: MachineCredentialRevocationReason
): Promise<number> {
  const rows = await ctx.db
    .query('chatroom_machineCredentials')
    .withIndex('by_delegatingCliSessionId', (q) => q.eq('delegatingCliSessionId', cliSessionDocId))
    .collect();

  return revokeRows(ctx, rows, reason);
}

async function revokeRows(
  ctx: MutationCtx,
  rows: readonly { _id: Id<'chatroom_machineCredentials'>; revokedAt?: number }[],
  reason: MachineCredentialRevocationReason
): Promise<number> {
  const now = Date.now();
  let revoked = 0;
  for (const row of rows) {
    if (row.revokedAt !== undefined) continue;
    await ctx.db.patch('chatroom_machineCredentials', row._id, {
      revokedAt: now,
      revokedReason: reason,
    });
    revoked++;
  }
  return revoked;
}

/**
 * Refuse a machine id that already belongs to another user. Without this guard a
 * caller could mint for a guessed id and the mint's supersede step would revoke
 * the owner's live credential, which is a cross-tenant denial of service.
 *
 * The create→register window can hold a live credential with no machine row, so
 * the credential table is checked too. A same-user row stays allowed: it is the
 * token this mint supersedes.
 */
async function assertMachineIdUnclaimed(
  ctx: MutationCtx,
  machineId: string,
  userId: Id<'users'>
): Promise<void> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  if (machine && machine.userId !== userId) throw notAuthorizedForMachine();

  const credentials = await ctx.db
    .query('chatroom_machineCredentials')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .collect();
  const foreignLive = credentials.some(
    (row) => row.revokedAt === undefined && row.userId !== userId
  );
  if (foreignLive) throw notAuthorizedForMachine();
}

/**
 * Mint one credential for a machine. The caller has already proved an active
 * host CLI session and passes its row id.
 *
 * Refuses while a `purging` tombstone exists, so a retried create can never
 * resurrect a deleted machine. Refuses a machine id that another user owns, so a
 * mint cannot revoke that owner's credential. Revokes the machine's earlier active
 * credential first, so an interrupted create leaves exactly one usable token.
 */
export async function mintMachineCredential(
  ctx: MutationCtx,
  input: MintMachineCredentialInput
): Promise<{ credential: string }> {
  assertMachineId(input.machineId);

  const pendingDeletion = await latestMachineDeletion(ctx, input.machineId);
  if (pendingDeletion?.status === 'purging') {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.MACHINE_DELETION_IN_PROGRESS,
      message: 'This machine is still being deleted. Retry in a minute.',
    });
  }

  await assertMachineIdUnclaimed(ctx, input.machineId, input.userId);
  await revokeMachineCredentials(ctx, input.machineId, 'superseded');

  const credential = generateMachineCredential();
  await ctx.db.insert('chatroom_machineCredentials', {
    machineId: input.machineId,
    userId: input.userId,
    tokenHash: await hashMachineCredential(credential),
    delegatingCliSessionId: input.cliSessionDocId,
    createdAt: Date.now(),
  });

  return { credential };
}
