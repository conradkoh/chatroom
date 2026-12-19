/**
 * The chatroom-scoped setup progress read for the chatroom header.
 *
 * One owned ephemeral child in, its derived phase and current steps out. The
 * read joins the room, its setup row and the current start request, so a step
 * report or a phase change updates the result on the next read. A missing or
 * foreign room, a main chatroom and a room with no setup row all return `null`.
 */

import { v, type Infer } from 'convex/values';

import { getEphemeralStart } from './request';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  deriveEphemeralPhase,
  ephemeralSetupPhaseValidator,
  normalizeChatroomType,
} from '../../entities/chatroom';
import {
  activeEphemeralStartError,
  activeEphemeralStartStepId,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
  ephemeralStartStepValidator,
  initialSteps,
} from '../../entities/ephemeral-start';
import { getEphemeralSetup } from '../chatroom/ephemeral-eligibility';

/** One ephemeral child's setup progress as the chatroom header reads it. */
export const ephemeralSetupProgressValidator = v.object({
  phase: ephemeralSetupPhaseValidator,
  archived: v.boolean(),
  steps: v.array(ephemeralStartStepValidator),
  errorCategory: v.optional(ephemeralStartErrorValidator),
  errorMessage: v.optional(v.string()),
  failedStep: v.optional(ephemeralStartStepIdValidator),
  credentialWarning: v.optional(ephemeralCredentialWarningValidator),
});

/** TS type of one setup progress read. */
export type EphemeralSetupProgress = Infer<typeof ephemeralSetupProgressValidator>;

/** Read one owned ephemeral child's setup progress, or `null` when it has none. */
// fallow-ignore-next-line complexity
export async function getEphemeralSetupProgress(
  ctx: QueryCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'> }
): Promise<EphemeralSetupProgress | null> {
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (chatroom === null || chatroom.ownerId !== input.userId) return null;
  if (normalizeChatroomType(chatroom.type) !== 'ephemeral') return null;

  const setup = await getEphemeralSetup(ctx, input.chatroomId);
  if (setup === null) return null;

  const request =
    setup.startRequestId === undefined
      ? null
      : await getEphemeralStart(ctx, {
          userId: input.userId,
          requestId: setup.startRequestId,
        });

  const errorCategory = activeEphemeralStartError(request?.errorCategory);
  const failedStep = activeEphemeralStartStepId(request?.failedStep);

  return {
    phase: deriveEphemeralPhase({
      requestStatus: request?.status,
      copyCompletedAt: setup.copyCompletedAt,
      deleteState: setup.deleteState,
    }),
    archived: chatroom.status === 'completed',
    steps: request?.steps ?? initialSteps(),
    ...(errorCategory === undefined ? {} : { errorCategory }),
    ...(errorCategory === undefined || request?.errorMessage === undefined
      ? {}
      : { errorMessage: request.errorMessage }),
    ...(failedStep === undefined ? {} : { failedStep }),
    ...(setup.credentialWarning === undefined
      ? {}
      : { credentialWarning: setup.credentialWarning }),
  };
}
