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

/** The result of reading one caller-supplied first message. */
export type ParsedFirstMessage =
  { status: 'absent' } | { status: 'blank' } | { status: 'ok'; content: string };

/**
 * Read one caller-supplied first message at its boundary. A blank value is a
 * caller error, so no stored content is ever an empty string.
 */
export function parseFirstMessage(raw: string | undefined): ParsedFirstMessage {
  if (raw === undefined) return { status: 'absent' };
  const content = raw.trim();
  return content === '' ? { status: 'blank' } : { status: 'ok', content };
}

/** The two setup fields that carry a pending first message. */
export interface PendingFirstMessageFields {
  firstMessageRequestedAt?: number | undefined;
  firstMessageContent?: string | undefined;
  firstMessageCodesketches?:
    { name: string; files: { path: string; content: string }[] }[] | undefined;
}

/** A stored first message that no dispatch and no skip has settled yet. */
export interface PendingFirstMessage {
  content: string;
  requestedAt: number;
  attachedCodesketches?: { name: string; files: { path: string; content: string }[] }[] | undefined;
}

function hasPendingPair(fields: PendingFirstMessageFields): fields is PendingFirstMessageFields & {
  firstMessageRequestedAt: number;
  firstMessageContent: string;
} {
  return fields.firstMessageRequestedAt !== undefined && fields.firstMessageContent !== undefined;
}

function attachedCodesketchesField(
  fields: PendingFirstMessageFields
): Pick<PendingFirstMessage, 'attachedCodesketches'> | Record<string, never> {
  const codesketches = fields.firstMessageCodesketches;
  if (!codesketches?.length) return {};
  return { attachedCodesketches: codesketches };
}

/**
 * Read the pending marker and the stored content as one value. The two fields
 * are only ever written together, so a partial pair means nothing to settle.
 */
export function pendingFirstMessageOf(
  fields: PendingFirstMessageFields
): PendingFirstMessage | null {
  if (!hasPendingPair(fields)) return null;
  return {
    content: fields.firstMessageContent,
    requestedAt: fields.firstMessageRequestedAt,
    ...attachedCodesketchesField(fields),
  };
}
