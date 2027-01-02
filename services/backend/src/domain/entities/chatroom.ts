/**
 * Domain Model: Chatroom Kind and Ephemeral Setup
 *
 * A chatroom is `main` or `ephemeral`. The field is optional during rollout:
 * an absent value means `main`, and one migration backfills every existing row.
 * A later slice makes the field mandatory; that change is out of scope here.
 *
 * An ephemeral chatroom belongs to exactly one `main` parent, is never shared,
 * and never stores backlog rows. Its setup phase is derived from facts — the
 * current start request and whether the workspace copy finished — so no write
 * fans out to the app-wide chatroom listing.
 *
 * @see docs/features/ephemeral-chatroom.md
 */

import { v } from 'convex/values';
import { z } from 'zod';

import { toLiteralValidators } from './_shared/v-literals-of';
import { EPHEMERAL_START_RUN_DEADLINE_MS } from './ephemeral-start';

// ─── Chatroom type ──────────────────────────────────────────────────────────

const chatroomTypeSchema = z.enum(['main', 'ephemeral']);

/** TS type of one chatroom type. */
export type ChatroomType = z.infer<typeof chatroomTypeSchema>;

/** Readonly tuple of every chatroom type. */
// fallow-ignore-next-line unused-export
export const CHATROOM_TYPES = chatroomTypeSchema.options;

/** Convex validator for `chatroom_rooms.type`. */
export const chatroomTypeValidator = v.union(...toLiteralValidators(CHATROOM_TYPES));

/**
 * Resolve a stored type to its meaning. An absent type means `main`, so old
 * rows keep working before and after the backfill.
 */
export function normalizeChatroomType(type: ChatroomType | undefined): ChatroomType {
  return type ?? 'main';
}

/** True when a stored room row reads as a main chatroom. */
export function isMainChatroom(room: { type?: ChatroomType | undefined }): boolean {
  return normalizeChatroomType(room.type) === 'main';
}

// ─── Ephemeral setup phase ──────────────────────────────────────────────────

const ephemeralSetupPhaseSchema = z.enum([
  'preparing',
  'starting',
  'ready',
  'failed',
  'deleting',
  'delete-failed',
]);

/** TS type of one derived ephemeral setup phase. */
export type EphemeralSetupPhase = z.infer<typeof ephemeralSetupPhaseSchema>;

/** Readonly tuple of every setup phase. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_SETUP_PHASES = ephemeralSetupPhaseSchema.options;

/** Convex validator for a derived setup phase. */
export const ephemeralSetupPhaseValidator = v.union(...toLiteralValidators(EPHEMERAL_SETUP_PHASES));

/** The current start request status the phase reads. */
export type EphemeralPhaseRequestStatus =
  'queued' | 'claimed' | 'running' | 'ready' | 'failed' | 'timed_out' | 'cancelled';

const ephemeralDeleteStateSchema = z.enum(['requested', 'claimed', 'failed']);

/** TS type of the host-pulled delete state on a setup row. */
export type EphemeralDeleteState = z.infer<typeof ephemeralDeleteStateSchema>;

/** Convex validator for `chatroom_ephemeralSetups.deleteState`. */
export const ephemeralDeleteStateValidator = v.union(
  ...toLiteralValidators(ephemeralDeleteStateSchema.options)
);

/**
 * What the queued host cleanup must do. `delete` removes the room with its
 * facts; `archive` keeps the completed room and removes only copied-workspace
 * facts. `archive` is stored data; keep the literal.
 */
const ephemeralCleanupKindSchema = z.enum(['delete', 'archive']);

/** TS type of one queued host cleanup outcome. */
export type EphemeralCleanupKind = z.infer<typeof ephemeralCleanupKindSchema>;

/** Convex validator for `chatroom_ephemeralSetups.cleanupKind`. */
export const ephemeralCleanupKindValidator = v.union(
  ...toLiteralValidators(ephemeralCleanupKindSchema.options)
);

/**
 * The cleanup state a completed row reports. A queued cleanup reads `pending`;
 * a failed one waits for the explicit retry.
 */
const ephemeralCleanupStateSchema = z.enum(['pending', 'failed']);

/** TS type of one derived cleanup state. */
export type EphemeralCleanupState = z.infer<typeof ephemeralCleanupStateSchema>;

/** Convex validator for a derived cleanup state. */
export const ephemeralCleanupStateValidator = v.union(
  ...toLiteralValidators(ephemeralCleanupStateSchema.options)
);

/** Derive the cleanup state the completed child row shows from the queue. */
export function deriveEphemeralCleanupState(
  deleteState: EphemeralDeleteState | undefined
): EphemeralCleanupState | undefined {
  if (deleteState === 'requested' || deleteState === 'claimed') return 'pending';
  if (deleteState === 'failed') return 'failed';
  return undefined;
}

export interface DeriveEphemeralPhaseInput {
  requestStatus?: EphemeralPhaseRequestStatus | undefined;
  copyCompletedAt?: number | undefined;
  deleteState?: EphemeralDeleteState | undefined;
}

/**
 * Derive the one phase the nested row shows. A delete state wins; then a
 * terminal request failure; then readiness, which needs both the request and
 * the copy; then the copy/start split. When the request is absent, the setup
 * facts decide, so a retained row never falls back to `preparing`.
 */
// fallow-ignore-next-line complexity
export function deriveEphemeralPhase(input: DeriveEphemeralPhaseInput): EphemeralSetupPhase {
  if (input.deleteState === 'failed') return 'delete-failed';
  if (input.deleteState === 'requested' || input.deleteState === 'claimed') return 'deleting';

  const status = input.requestStatus;
  if (status === 'failed' || status === 'timed_out') return 'failed';
  if (status === 'ready') return input.copyCompletedAt === undefined ? 'starting' : 'ready';
  if (status === 'claimed' || status === 'running') {
    return input.copyCompletedAt === undefined ? 'preparing' : 'starting';
  }
  // The request can be absent after retention. A recorded copy still proves the
  // child started, so a setup never falls back to `preparing`.
  if (status === undefined) {
    return input.copyCompletedAt === undefined ? 'preparing' : 'ready';
  }
  // A `queued` or `cancelled` start has no setup phase left. A cancelled start
  // also keeps the completed flag, which wins at the row.
  return 'preparing';
}

// ─── Create-time agent model preset choice ──────────────────────────────────

/**
 * How `createEphemeralChatroom` resolved the child's agent model preset.
 * `'inherit'` copies the parent selection and starts from the parent launch
 * rows. `'chosen'` means the create call chose a preset or `none`; the child
 * selection and child launch rows are authoritative. An absent value on an
 * older setup row reads as `'inherit'`.
 */
const ephemeralAgentModelPresetChoiceSchema = z.enum(['inherit', 'chosen']);

/** TS type for the stored create-time preset choice record. */
export type EphemeralAgentModelPresetChoice = z.infer<typeof ephemeralAgentModelPresetChoiceSchema>;

/** Convex validator for `chatroom_ephemeralSetups.agentModelPresetChoice`. */
export const ephemeralAgentModelPresetChoiceValidator = v.union(
  ...toLiteralValidators(ephemeralAgentModelPresetChoiceSchema.options)
);

// ─── Name and delete constants ──────────────────────────────────────────────

/** The existing rename limit, so a generated name can always be saved again. */
const CHATROOM_NAME_MAX_LENGTH = 100;

/** A parent name to derive from, when the parent has none. */
const FALLBACK_PARENT_NAME = 'Chatroom';

/**
 * A generated child name: `<parent> · ephemeral HH:MM` in UTC. The parent
 * segment is shortened so the whole name stays inside the rename limit.
 */
export function defaultEphemeralName(parentName: string | undefined, now: number): string {
  const parent = (parentName?.trim() || FALLBACK_PARENT_NAME).slice(0, 60);
  const time = new Date(now).toISOString().slice(11, 16);
  return `${parent} · ephemeral ${time}`.slice(0, CHATROOM_NAME_MAX_LENGTH);
}

/** A claimed host holds a delete this long before the sweep requeues it. */
export const EPHEMERAL_DELETE_LEASE_MS = 120_000;

/** Delete claims after which a lost host fails the delete instead of requeueing. */
export const EPHEMERAL_DELETE_MAX_ATTEMPTS = 3;

/**
 * A requested delete waits this long for a host before `host-offline`. The
 * workspace host serves one request at a time and serves a delete before a
 * start, so a delete queued behind a start waits for that start's run.
 */
export const EPHEMERAL_DELETE_DEADLINE_MS = EPHEMERAL_START_RUN_DEADLINE_MS + 5 * 60_000;

/** The fixed reason when a requested delete outlives its host. */
export const EPHEMERAL_DELETE_HOST_OFFLINE = 'host-offline';

/** The fixed reason when every delete claim was lost. */
export const EPHEMERAL_DELETE_HOST_LOST = 'host-lost';
