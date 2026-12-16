/**
 * The nested-row view of one ephemeral child.
 *
 * The phase is derived from the setup facts, so the parent query never stores
 * progress and never invalidates the app-wide listing. `missingParent` stays
 * true after the parent is deleted, so the row can still offer delete.
 */

import { v, type Infer } from 'convex/values';

import { getEphemeralSetup } from './ephemeral-eligibility';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  deriveEphemeralCleanupState,
  deriveEphemeralPhase,
  ephemeralCleanupStateValidator,
  ephemeralSetupPhaseValidator,
} from '../../entities/chatroom';
import {
  EPHEMERAL_START_ERRORS,
  EPHEMERAL_START_STEPS,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
  type EphemeralStartError,
  type EphemeralStartStepId,
  type StoredEphemeralStartError,
  type StoredEphemeralStartStepId,
} from '../../entities/ephemeral-start';

/** One child as the sidebar reads it. */
export const ephemeralChildValidator = v.object({
  chatroomId: v.id('chatroom_rooms'),
  name: v.optional(v.string()),
  type: v.literal('ephemeral'),
  phase: ephemeralSetupPhaseValidator,
  machineId: v.optional(v.string()),
  errorCategory: v.optional(ephemeralStartErrorValidator),
  failedStep: v.optional(ephemeralStartStepIdValidator),
  deleteError: v.optional(v.string()),
  credentialWarning: v.optional(ephemeralCredentialWarningValidator),
  cleanupState: v.optional(ephemeralCleanupStateValidator),
  archived: v.boolean(),
  hasUnread: v.boolean(),
  missingParent: v.boolean(),
  createdAt: v.number(),
});

/**
 * One child as an owner-wide listing reads it: the existing child view plus the
 * parent it nests under. The child view itself does not change.
 */
export const listedEphemeralChildValidator = v.object({
  ...ephemeralChildValidator.fields,
  parentChatroomId: v.id('chatroom_rooms'),
});

export type ListedEphemeralChild = Infer<typeof listedEphemeralChildValidator>;

/** The one child view. The validator above is its runtime schema. */
export type EphemeralChild = Infer<typeof ephemeralChildValidator>;

/** A stored error category the active UI copy can render, or undefined for a retired literal. */
function activeErrorCategory(
  category: StoredEphemeralStartError | undefined
): EphemeralStartError | undefined {
  if (category === undefined) return undefined;
  return (EPHEMERAL_START_ERRORS as readonly string[]).includes(category)
    ? (category as EphemeralStartError)
    : undefined;
}

/** A stored failed step the active UI copy can render, or undefined for a retired literal. */
function activeFailedStep(
  step: StoredEphemeralStartStepId | undefined
): EphemeralStartStepId | undefined {
  if (step === undefined) return undefined;
  return (EPHEMERAL_START_STEPS as readonly string[]).includes(step)
    ? (step as EphemeralStartStepId)
    : undefined;
}

/** The one child view, derived from its stored facts. */
// fallow-ignore-next-line complexity
function buildEphemeralChild(input: {
  chatroom: Doc<'chatroom_rooms'>;
  setup: Doc<'chatroom_ephemeralSetups'> | null;
  request: Doc<'chatroom_ephemeralStartRequests'> | null;
  missingParent: boolean;
  hasUnread: boolean;
}): EphemeralChild {
  const { chatroom, setup, request } = input;
  const cleanupState = deriveEphemeralCleanupState(setup?.deleteState);
  const errorCategory = activeErrorCategory(request?.errorCategory);
  const failedStep = activeFailedStep(request?.failedStep);
  return {
    chatroomId: chatroom._id,
    type: 'ephemeral' as const,
    phase: deriveEphemeralPhase({
      requestStatus: request?.status,
      copyCompletedAt: setup?.copyCompletedAt,
      deleteState: setup?.deleteState,
    }),
    missingParent: input.missingParent,
    archived: chatroom.status === 'completed',
    hasUnread: input.hasUnread,
    createdAt: chatroom._creationTime,
    ...(chatroom.name === undefined ? {} : { name: chatroom.name }),
    ...(setup?.machineId === undefined ? {} : { machineId: setup.machineId }),
    ...(errorCategory === undefined ? {} : { errorCategory }),
    ...(failedStep === undefined ? {} : { failedStep }),
    ...(setup?.deleteError === undefined ? {} : { deleteError: setup.deleteError }),
    ...(cleanupState === undefined ? {} : { cleanupState }),
    ...(setup?.credentialWarning === undefined
      ? {}
      : { credentialWarning: setup.credentialWarning }),
  };
}

/** Read the start request a setup names, if the setup names one. */
async function readStartRequest(
  ctx: QueryCtx,
  setup: Doc<'chatroom_ephemeralSetups'> | null
): Promise<Doc<'chatroom_ephemeralStartRequests'> | null> {
  if (setup?.startRequestId === undefined) return null;
  return await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
}

/** Read the facts one child view needs. Both child queries call this one function. */
export async function readEphemeralChild(
  ctx: QueryCtx,
  input: {
    userId: Id<'users'>;
    child: Doc<'chatroom_rooms'>;
    missingParent: boolean;
  }
): Promise<EphemeralChild> {
  const setup = await getEphemeralSetup(ctx, input.child._id);
  const request = await readStartRequest(ctx, setup);
  // One narrow point read per child: the materialized unread flag is the only
  // source that also reflects Mark as Unread.
  const unread = await ctx.db
    .query('chatroom_unreadStatus')
    .withIndex('by_userId_chatroomId', (q) =>
      q.eq('userId', input.userId).eq('chatroomId', input.child._id)
    )
    .first();
  return buildEphemeralChild({
    chatroom: input.child,
    setup,
    request,
    missingParent: input.missingParent,
    hasUnread: unread?.hasUnread ?? false,
  });
}
