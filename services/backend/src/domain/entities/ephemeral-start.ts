/**
 * Ephemeral start request — the status, step and error vocabulary.
 *
 * One row records one attempt to prepare an ephemeral chatroom's copied
 * workspace on its workspace host. The row is owner-scoped and host-claimed.
 * The host writes progress and the terminal outcome; the backend sweep writes
 * every time-based transition.
 *
 * The three active steps are the host-only setup order: claim the host, copy
 * the workspace, register the copied workspace on the source machine. Steps
 * move forward only, and `ready` requires all three succeeded plus the copy and
 * workspace facts.
 *
 * Phase 1 stored validators also accept the retired Docker-era step and error
 * literals, so a deploy with existing rows succeeds. Phase 2 narrows them after
 * the verification queries in the migration record prove the rows are gone.
 *
 * The fixed copy lives here so the host can never send user-facing text. The
 * category and the failed step are the only error inputs the host sends.
 *
 * @see docs/conventions/domain-models.md
 */

import { v, type Infer } from 'convex/values';
import { z } from 'zod';

import { toLiteralValidators } from './_shared/v-literals-of';

// ─── Steps ──────────────────────────────────────────────────────────────────

/** The three active host-only setup steps, in host execution order. */
const ephemeralStartStepIdSchema = z.enum(['claim-host', 'copy-workspace', 'register-workspace']);

/** TS type of one active setup step id. */
export type EphemeralStartStepId = z.infer<typeof ephemeralStartStepIdSchema>;

/** Readonly tuple of every active setup step id. */
export const EPHEMERAL_START_STEPS = ephemeralStartStepIdSchema.options;

/** Convex validator for one active setup step id. */
export const ephemeralStartStepIdValidator = v.union(...toLiteralValidators(EPHEMERAL_START_STEPS));

/** The retired six-step vocabulary still present on stored request rows. */
const legacyEphemeralStartStepIdSchema = z.enum([
  'claim-host',
  'prepare-image',
  'deliver-credentials',
  'create-machine',
  'open-channel',
  'register-daemon',
]);

/** TS type of one legacy stored step id. */
export type LegacyEphemeralStartStepId = z.infer<typeof legacyEphemeralStartStepIdSchema>;

/** Readonly tuple of the retired six-step vocabulary. */
// fallow-ignore-next-line unused-export
export const LEGACY_EPHEMERAL_START_STEPS = legacyEphemeralStartStepIdSchema.options;

/** Every literal a stored start request step id may carry in Phase 1. */
const STORED_START_STEPS = [
  ...EPHEMERAL_START_STEPS,
  ...LEGACY_EPHEMERAL_START_STEPS.filter(
    (step): step is LegacyEphemeralStartStepId =>
      !(EPHEMERAL_START_STEPS as readonly string[]).includes(step)
  ),
] as const;

/** TS type of one stored start request step id. */
export type StoredEphemeralStartStepId = (typeof STORED_START_STEPS)[number];

/** Convex validator for a stored step id. Accepts legacy literals until Phase 2. */
export const ephemeralStartStoredStepIdValidator = v.union(
  ...toLiteralValidators(STORED_START_STEPS)
);

/** The state of one setup step. */
const ephemeralStartStepStateSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
]);

/** TS type of one setup step state. */
export type EphemeralStartStepState = z.infer<typeof ephemeralStartStepStateSchema>;

/** Convex validator for one setup step state. */
// fallow-ignore-next-line unused-export
export const ephemeralStartStepStateValidator = v.union(
  ...toLiteralValidators(ephemeralStartStepStateSchema.options)
);

/** Convex validator for one stored setup step. */
export const ephemeralStartStepValidator = v.object({
  id: ephemeralStartStoredStepIdValidator,
  state: ephemeralStartStepStateValidator,
  startedAt: v.optional(v.number()),
  finishedAt: v.optional(v.number()),
});

/** The stored step shape carried by every request row, derived from its validator. */
export type EphemeralStartStep = Infer<typeof ephemeralStartStepValidator>;

// ─── Statuses ───────────────────────────────────────────────────────────────

/** Request statuses. `ready`, `failed`, `timed_out` and `cancelled` are terminal. */
const ephemeralStartStatusSchema = z.enum([
  'queued',
  'claimed',
  'running',
  'ready',
  'failed',
  'timed_out',
  'cancelled',
]);

/** TS type of a request status. */
export type EphemeralStartStatus = z.infer<typeof ephemeralStartStatusSchema>;

/** Readonly tuple of every request status. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_START_STATUSES = ephemeralStartStatusSchema.options;

/** Convex validator for `chatroom_ephemeralStartRequests.status`. */
export const ephemeralStartStatusValidator = v.union(
  ...toLiteralValidators(EPHEMERAL_START_STATUSES)
);

/** Terminal statuses. A terminal request is immutable. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_START_TERMINAL_STATUSES = [
  'ready',
  'failed',
  'timed_out',
  'cancelled',
] as const satisfies readonly EphemeralStartStatus[];

/** True when a request status is terminal. */
export function isTerminalStartStatus(status: EphemeralStartStatus): boolean {
  return EPHEMERAL_START_TERMINAL_STATUSES.some((value) => value === status);
}

// ─── Errors ─────────────────────────────────────────────────────────────────

/** Every active terminal error category. The host never sends the three time causes. */
const ephemeralStartErrorSchema = z.enum([
  'no-host',
  'host-lost',
  'setup-timeout',
  'workspace-missing',
  'workspace-copy-failed',
  'workspace-register-failed',
]);

/** TS type of one active terminal error category. */
export type EphemeralStartError = z.infer<typeof ephemeralStartErrorSchema>;

/** Readonly tuple of every active terminal error category. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_START_ERRORS = ephemeralStartErrorSchema.options;

/** Convex validator for an active terminal error category. */
export const ephemeralStartErrorValidator = v.union(...toLiteralValidators(EPHEMERAL_START_ERRORS));

/** The retired error categories still present on stored request rows. */
const legacyEphemeralStartErrorSchema = z.enum([
  'no-host',
  'host-lost',
  'setup-timeout',
  'image-unavailable',
  'docker-unavailable',
  'credential-failed',
  'channel-failed',
  'registration-failed',
  'credential-revoked',
  'workspace-missing',
  'workspace-copy-failed',
]);

/** TS type of one legacy stored error category. */
export type LegacyEphemeralStartError = z.infer<typeof legacyEphemeralStartErrorSchema>;

/** Readonly tuple of the retired error vocabulary. */
// fallow-ignore-next-line unused-export
export const LEGACY_EPHEMERAL_START_ERRORS = legacyEphemeralStartErrorSchema.options;

/** Every literal a stored error category may carry in Phase 1. */
const STORED_START_ERRORS = [
  ...EPHEMERAL_START_ERRORS,
  ...LEGACY_EPHEMERAL_START_ERRORS.filter(
    (category): category is LegacyEphemeralStartError =>
      !(EPHEMERAL_START_ERRORS as readonly string[]).includes(category)
  ),
] as const;

/** TS type of one stored error category. */
export type StoredEphemeralStartError = (typeof STORED_START_ERRORS)[number];

/** Convex validator for a stored error category. Accepts legacy literals until Phase 2. */
export const ephemeralStartStoredErrorValidator = v.union(
  ...toLiteralValidators(STORED_START_ERRORS)
);

/** Causes that only the backend sweep may write. */
const EPHEMERAL_START_TIME_ERRORS = [
  'no-host',
  'host-lost',
  'setup-timeout',
] as const satisfies readonly EphemeralStartError[];

/** True when only the backend sweep may write this category. */
export function isTimeError(category: EphemeralStartError): boolean {
  return EPHEMERAL_START_TIME_ERRORS.some((value) => value === category);
}

/**
 * The three categories the workspace copy and registration own. They carry no
 * failed step, because they run before any host step that can fail separately.
 */
const WORKSPACE_ERRORS = [
  'workspace-missing',
  'workspace-copy-failed',
  'workspace-register-failed',
] as const;

/** Readonly tuple of the workspace-owned categories. */
// fallow-ignore-next-line unused-export
export const WORKSPACE_CATEGORIES = WORKSPACE_ERRORS;

/** False for the three step-less workspace categories. */
export function requiresFailedStep(category: EphemeralStartError): boolean {
  return !WORKSPACE_ERRORS.some((value) => value === category);
}

// ─── Credential warnings ────────────────────────────────────────────────────

/**
 * One non-blocking setup warning about a credential prerequisite. The host
 * sends only the code; the webapp owns the row text.
 */
const ephemeralCredentialWarningSchema = z.enum([
  'git-missing',
  'gh-missing',
  'gh-unauthenticated',
  'gh-check-failed',
]);

/** TS type of one credential warning code. */
export type EphemeralCredentialWarning = z.infer<typeof ephemeralCredentialWarningSchema>;

/** Readonly tuple of every credential warning code. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_CREDENTIAL_WARNINGS = ephemeralCredentialWarningSchema.options;

/** Convex validator for `chatroom_ephemeralSetups.credentialWarning`. */
export const ephemeralCredentialWarningValidator = v.union(
  ...toLiteralValidators(EPHEMERAL_CREDENTIAL_WARNINGS)
);

/** Fixed user-facing copy. The host never sends text. */
export const EPHEMERAL_START_ERROR_MESSAGES: Record<EphemeralStartError, string> = {
  'no-host': 'No workspace host is connected. Start the chatroom daemon on a host, then try again.',
  'host-lost': 'The host stopped responding during setup. Try again.',
  'setup-timeout':
    'Chatroom setup took longer than allowed and stopped. The host is still connected, so try again.',
  'workspace-missing':
    'The parent workspace is no longer on the host. Check the workspace, then try again.',
  'workspace-copy-failed': 'The workspace could not be copied on the host. Try again.',
  'workspace-register-failed': 'The copied workspace could not be registered. Try again.',
};

// ─── Constants ──────────────────────────────────────────────────────────────

/** Longest idempotency key a caller may send. */
export const EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** A claimed host holds the request this long before the sweep requeues it. */
export const EPHEMERAL_START_LEASE_MS = 120_000;

/** Claims after which a lost host fails the request instead of requeueing it. */
export const EPHEMERAL_START_MAX_ATTEMPTS = 3;

/** A queued request waits this long for a host before `no-host`. */
export const EPHEMERAL_START_QUEUE_DEADLINE_MS = 5 * 60_000;

/** A claimed request gets this long to finish before `setup-timeout`. */
export const EPHEMERAL_START_RUN_DEADLINE_MS = 10 * 60_000;

/** A terminal request is kept this long, then deleted. */
export const EPHEMERAL_START_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** A host whose last-seen time is older than this is not present. */
export const FLEET_HOST_PRESENCE_WINDOW_MS = 30_000;

/** A stopped host's presence row is kept this long, then deleted. */
export const FLEET_HOST_RETENTION_MS = FLEET_HOST_PRESENCE_WINDOW_MS + 24 * 60 * 60_000;

/** Rows one sweep pass handles per category. */
export const EPHEMERAL_START_SWEEP_BATCH = 50;

/** Longest host id or host name the backend stores. */
export const MAX_FLEET_HOST_LENGTH = 255;

// ─── Derived helpers ────────────────────────────────────────────────────────

/** The three steps in their initial `pending` state. */
export function initialSteps(): EphemeralStartStep[] {
  return EPHEMERAL_START_STEPS.map((id) => ({ id, state: 'pending' }));
}

/** A stored error category the active UI copy can render, or undefined for a retired literal. */
export function activeEphemeralStartError(
  category: StoredEphemeralStartError | undefined
): EphemeralStartError | undefined {
  if (category === undefined) return undefined;
  return (EPHEMERAL_START_ERRORS as readonly string[]).includes(category)
    ? (category as EphemeralStartError)
    : undefined;
}

/** A stored failed step the active UI copy can render, or undefined for a retired literal. */
export function activeEphemeralStartStepId(
  step: StoredEphemeralStartStepId | undefined
): EphemeralStartStepId | undefined {
  if (step === undefined) return undefined;
  return (EPHEMERAL_START_STEPS as readonly string[]).includes(step)
    ? (step as EphemeralStartStepId)
    : undefined;
}

/** Zero-based position of an active step. */
export function stepIndex(step: EphemeralStartStepId): number {
  return EPHEMERAL_START_STEPS.indexOf(step);
}

/** True when an idempotency key is non-empty and within the stored limit. */
export function isValidIdempotencyKey(value: string): boolean {
  return value.length >= 1 && value.length <= EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH;
}

/** True when a host id or host name is non-empty and within the stored limit. */
export function isValidFleetHostValue(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_FLEET_HOST_LENGTH;
}
