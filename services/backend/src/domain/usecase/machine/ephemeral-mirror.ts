/**
 * Ephemeral machine mirror — the backend half of the host-to-backend sync.
 *
 * The host fleet daemon owns `~/.chatroom/fleet/state.json` and is the source of
 * truth. This use case accepts a best-effort mirror write so the Machines list can
 * show ephemeral machines. Rules:
 *
 * - Only an ephemeral row is written. A `registered` row (or an untyped row, which
 *   means `registered`) is never converted and never patched by a mirror write.
 * - The mirror never writes `alias`. A rename belongs to the backend and must
 *   survive the next sync.
 * - A write against another user's machine fails. The owner check runs before the
 *   type check so a caller cannot probe another user's row type.
 * - A write while a `purging` tombstone exists is skipped, so a retried upsert can
 *   never resurrect a deleted machine.
 * - Deletion goes through `startMachineDeletion`, the same tombstone-first path as
 *   `machines.deleteMachine`. An absent row is `already_deleted`, not an error.
 *
 * No capability, status, liveness, workspace, agent, chatroom or project-root row
 * is created for an ephemeral machine.
 */

import { ConvexError } from 'convex/values';

import { startMachineDeletion } from './delete-machine';
import { latestMachineDeletion } from './latest-deletion';
import { revokeMachineCredentials } from './machine-credential';
import { MACHINE_PURGE_BUDGET } from './machine-scoped-tables';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  isValidFleetCreatedAt,
  isValidFleetImage,
  isValidMachineId,
  MAX_FLEET_IMAGE_LENGTH,
  MAX_MACHINE_ID_LENGTH,
  normalizeMachineType,
  type EphemeralFleetState,
} from '../../entities/machine';

export interface EphemeralMirrorInput {
  userId: Id<'users'>;
  machineId: string;
  hostname: string;
  os: string;
  fleetState: EphemeralFleetState;
  fleetImage: string;
  fleetCreatedAt: number;
}

export type MirrorWriteResult = { status: 'written' } | { status: 'skipped' };

export type MirrorDeleteResult = { status: 'deleted' } | { status: 'already_deleted' };

type MachineRow = Doc<'chatroom_machines'>;

const MAX_HOSTNAME_LENGTH = 255;
const MAX_OS_LENGTH = 32;

function invalidMirrorInput(
  field: string,
  message: string
): ConvexError<{
  code: string;
  message: string;
  fields: string[];
}> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
    message,
    fields: [field],
  });
}

function notAuthorizedForMachine(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE,
    message: 'Not authorized for this machine',
  });
}

function machineTypeConflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.MACHINE_TYPE_CONFLICT, message });
}

function assertLength(field: string, value: string, maxLength: number): void {
  if (value.length < 1 || value.length > maxLength) {
    throw invalidMirrorInput(field, `${field} must be between 1 and ${maxLength} characters`);
  }
}

function assertFleetCreatedAt(value: number, now: number): void {
  if (!isValidFleetCreatedAt(value, now)) {
    throw invalidMirrorInput(
      'fleetCreatedAt',
      'fleetCreatedAt must be a positive epoch time in milliseconds, not in the future'
    );
  }
}

/** Validate the mirror write before any database read. Pure given its input. */
function validateEphemeralMirrorInput(
  input: Omit<EphemeralMirrorInput, 'userId'>,
  now: number
): void {
  if (!isValidMachineId(input.machineId)) {
    throw invalidMirrorInput(
      'machineId',
      `machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`
    );
  }
  assertLength('hostname', input.hostname, MAX_HOSTNAME_LENGTH);
  assertLength('os', input.os, MAX_OS_LENGTH);
  if (!isValidFleetImage(input.fleetImage)) {
    throw invalidMirrorInput(
      'fleetImage',
      `fleetImage must be between 1 and ${MAX_FLEET_IMAGE_LENGTH} characters`
    );
  }
  assertFleetCreatedAt(input.fleetCreatedAt, now);
}

function findMachineByMachineId(ctx: MutationCtx, machineId: string) {
  return ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
}

/** Owner first, then type: a caller cannot probe another user's row type. */
function assertMirrorTarget(existing: MachineRow, userId: Id<'users'>): void {
  if (existing.userId !== userId) throw notAuthorizedForMachine();
  if (normalizeMachineType(existing.type) !== 'ephemeral') {
    throw machineTypeConflict('This machineId belongs to a registered machine');
  }
}

/** Patch the mirror-owned fields. `alias` is backend-owned and never written here. */
async function patchEphemeralMachine(
  ctx: MutationCtx,
  existing: MachineRow,
  input: EphemeralMirrorInput,
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_machines', existing._id, {
    hostname: input.hostname,
    os: input.os,
    type: 'ephemeral',
    fleetState: input.fleetState,
    fleetImage: input.fleetImage,
    fleetCreatedAt: input.fleetCreatedAt,
    fleetSyncedAt: now,
  });
}

/** Insert a new mirror row unless a purging tombstone blocks resurrection. */
async function insertEphemeralMachine(
  ctx: MutationCtx,
  input: EphemeralMirrorInput,
  now: number
): Promise<boolean> {
  const latestDeletion = await latestMachineDeletion(ctx, input.machineId);
  if (latestDeletion?.status === 'purging') return false;

  await ctx.db.insert('chatroom_machines', {
    machineId: input.machineId,
    userId: input.userId,
    hostname: input.hostname,
    os: input.os,
    registeredAt: now,
    type: 'ephemeral',
    fleetState: input.fleetState,
    fleetImage: input.fleetImage,
    fleetCreatedAt: input.fleetCreatedAt,
    fleetSyncedAt: now,
  });
  return true;
}

/**
 * Mirror one ephemeral machine. The caller has already authenticated the session.
 * Idempotent by `machineId`: a repeat call patches the same row.
 */
export async function writeEphemeralMirror(
  ctx: MutationCtx,
  input: EphemeralMirrorInput
): Promise<MirrorWriteResult> {
  const now = Date.now();
  validateEphemeralMirrorInput(input, now);

  const existing = await findMachineByMachineId(ctx, input.machineId);
  if (!existing) {
    const inserted = await insertEphemeralMachine(ctx, input, now);
    return inserted ? { status: 'written' } : { status: 'skipped' };
  }

  assertMirrorTarget(existing, input.userId);
  await patchEphemeralMachine(ctx, existing, input, now);
  return { status: 'written' };
}

/**
 * Delete one ephemeral machine through the shared tombstone-first path. The caller
 * has already authenticated the session and the host is the deletion authority: it
 * already stopped the container, so this path does not require an offline status
 * (`requireOffline: false`). With a real in-machine daemon the row can still read
 * online, because the host deletes before the daemon's status flips. A missing
 * status also counts as offline.
 *
 * A row that is already gone still revokes its credentials, so a repeat delete
 * cannot leave a working token behind.
 */
export async function deleteEphemeralMirror(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; machineId: string }
): Promise<MirrorDeleteResult> {
  if (!isValidMachineId(input.machineId)) {
    throw invalidMirrorInput(
      'machineId',
      `machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`
    );
  }

  const existing = await findMachineByMachineId(ctx, input.machineId);
  if (!existing) {
    await revokeMachineCredentials(ctx, input.machineId, 'machine-deleted');
    return { status: 'already_deleted' };
  }
  assertMirrorTarget(existing, input.userId);

  const result = await startMachineDeletion(ctx, {
    machineId: input.machineId,
    userId: input.userId,
    initiatedBy: 'user',
    inlineBudget: MACHINE_PURGE_BUDGET,
    requireOffline: false,
  });

  return result.status === 'deleted' ? { status: 'deleted' } : { status: 'already_deleted' };
}
