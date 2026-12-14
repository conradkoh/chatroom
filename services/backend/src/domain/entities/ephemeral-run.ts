/**
 * Ephemeral run — the vocabulary for "run one backlog item in a child".
 *
 * A run is armed when the create call or the existing-child mutation records a
 * backlog item and a pending marker. The ready transition dispatches it once:
 * one user message, inherited agent starts, and a cleared marker.
 */

import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';
import type { EphemeralSetupPhase } from './chatroom';

/** The one message an ephemeral run sends. Never asked of the client. */
export const EPHEMERAL_RUN_MESSAGE = 'Raise a PR for the attached backlog item';

/** Why a pending run settled without sending. Stored on the setup row. */
export const EPHEMERAL_RUN_SKIP_REASONS = [
  'item-unavailable',
  'chatroom-not-active',
  'expired',
] as const;
export type EphemeralRunSkipReason = (typeof EPHEMERAL_RUN_SKIP_REASONS)[number];
export const ephemeralRunSkipReasonValidator = v.union(
  ...toLiteralValidators(EPHEMERAL_RUN_SKIP_REASONS)
);

/** A child in one of these phases is a valid run target and may be queued. */
export const EPHEMERAL_RUN_TARGET_PHASES = ['preparing', 'starting', 'ready'] as const;
export type EphemeralRunTargetPhase = (typeof EPHEMERAL_RUN_TARGET_PHASES)[number];

const RUN_TARGET_PHASES: ReadonlySet<EphemeralSetupPhase> = new Set<EphemeralSetupPhase>(
  EPHEMERAL_RUN_TARGET_PHASES
);

/** Narrow one setup phase to the phases that accept a run, so no caller casts. */
export function isEphemeralRunTargetPhase(
  phase: EphemeralSetupPhase
): phase is EphemeralRunTargetPhase {
  return RUN_TARGET_PHASES.has(phase);
}

/** The sweep waits this long before it rescues a run the scheduled dispatch did not clear. */
export const EPHEMERAL_RUN_DISPATCH_GRACE_MS = 60_000;
/** An undispatched run on an abandoned child stops being pending after this. */
export const EPHEMERAL_RUN_PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EPHEMERAL_RUN_SWEEP_BATCH = 20;
