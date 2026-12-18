/**
 * Ephemeral first message — the vocabulary for the user-authored message a
 * create call stores and the ready transition delivers once.
 *
 * The pending state lives on the setup row beside the run marker. The two
 * pending deliveries settle independently, first message then run.
 */

import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

/** Why a pending first message settled without sending. Stored on the setup row. */
const EPHEMERAL_FIRST_MESSAGE_SKIP_REASONS = ['chatroom-not-active', 'expired'] as const;
export type EphemeralFirstMessageSkipReason = (typeof EPHEMERAL_FIRST_MESSAGE_SKIP_REASONS)[number];
export const ephemeralFirstMessageSkipReasonValidator = v.union(
  ...toLiteralValidators(EPHEMERAL_FIRST_MESSAGE_SKIP_REASONS)
);
