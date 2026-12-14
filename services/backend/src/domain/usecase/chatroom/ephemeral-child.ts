/**
 * The nested-row view of one ephemeral child.
 *
 * The phase is derived from the setup facts, so the parent query never stores
 * progress and never invalidates the app-wide listing. `missingParent` stays
 * true after the parent is deleted, so the row can still offer delete.
 */

import { v } from 'convex/values';

import type { Doc } from '../../../../convex/_generated/dataModel';
import {
  deriveEphemeralCleanupState,
  deriveEphemeralPhase,
  ephemeralCleanupStateValidator,
  ephemeralSetupPhaseValidator,
} from '../../entities/chatroom';
import {
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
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

/** The one child view, derived from its stored facts. */
// fallow-ignore-next-line complexity
export function buildEphemeralChild(input: {
  chatroom: Doc<'chatroom_rooms'>;
  setup: Doc<'chatroom_ephemeralSetups'> | null;
  request: Doc<'chatroom_ephemeralStartRequests'> | null;
  missingParent: boolean;
  hasUnread: boolean;
}) {
  const { chatroom, setup, request } = input;
  const cleanupState = deriveEphemeralCleanupState(setup?.deleteState);
  return {
    chatroomId: chatroom._id,
    type: 'ephemeral' as const,
    phase: deriveEphemeralPhase({
      requestStatus: request?.status,
      copyCompletedAt: setup?.copyCompletedAt,
      machineId: setup?.machineId,
      deleteState: setup?.deleteState,
    }),
    missingParent: input.missingParent,
    archived: chatroom.status === 'completed',
    hasUnread: input.hasUnread,
    createdAt: chatroom._creationTime,
    ...(chatroom.name === undefined ? {} : { name: chatroom.name }),
    ...(setup?.machineId === undefined ? {} : { machineId: setup.machineId }),
    ...(request?.errorCategory === undefined ? {} : { errorCategory: request.errorCategory }),
    ...(request?.failedStep === undefined ? {} : { failedStep: request.failedStep }),
    ...(setup?.deleteError === undefined ? {} : { deleteError: setup.deleteError }),
    ...(cleanupState === undefined ? {} : { cleanupState }),
    ...(setup?.credentialWarning === undefined
      ? {}
      : { credentialWarning: setup.credentialWarning }),
  };
}
