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
import { omitUndefined } from '../../../../convex/lib/omitUndefined';
import {
  deriveEphemeralCleanupState,
  deriveEphemeralPhase,
  ephemeralCleanupStateValidator,
  ephemeralSetupPhaseValidator,
  type EphemeralSetupPhase,
} from '../../entities/chatroom';
import {
  activeEphemeralStartError,
  activeEphemeralStartStepId,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
  type EphemeralCredentialWarning,
  type EphemeralStartError,
  type EphemeralStartStepId,
  type EphemeralStartStatus,
  type StoredEphemeralStartError,
  type StoredEphemeralStartStepId,
} from '../../entities/ephemeral-start';
import {
  readPrimaryWorkspaceBranch,
  type PrimaryWorkspaceBranch,
} from '../workspace/read-primary-workspace-branch';

/** One child as the sidebar reads it. */
export const ephemeralChildValidator = v.object({
  chatroomId: v.id('chatroom_rooms'),
  name: v.optional(v.string()),
  /** Live branch of the child's primary workspace. Omitted when unknown. Raw 'HEAD' means detached. */
  branch: v.optional(v.string()),
  /** Remembered last non-resting branch of the child's primary workspace. Omitted when none. */
  rememberedBranch: v.optional(v.string()),
  /** Repository default branch of the child's primary workspace. Omitted when unknown. */
  defaultBranch: v.optional(v.string()),
  type: v.literal('ephemeral'),
  phase: ephemeralSetupPhaseValidator,
  machineId: v.optional(v.string()),
  errorCategory: v.optional(ephemeralStartErrorValidator),
  failedStep: v.optional(ephemeralStartStepIdValidator),
  deleteError: v.optional(v.string()),
  credentialWarning: v.optional(ephemeralCredentialWarningValidator),
  cleanupState: v.optional(ephemeralCleanupStateValidator),
  completed: v.boolean(),
  /** @deprecated Use `completed`. Kept so older webapp bundles keep reading the child view. */
  archived: v.boolean(),
  hasUnread: v.boolean(),
  /** The child's own mark, normalized: an absent stored value reads false. */
  sensitive: v.boolean(),
  /**
   * The child's own mark or its parent main chatroom's mark. The one read-time
   * inheritance rule. Never stored.
   */
  effectiveSensitive: v.boolean(),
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

/**
 * The status fields the child view and the setup progress read both derive
 * from the stored facts. One place maps retired literals and gates the
 * credential warning.
 */
export interface EphemeralChildStatus {
  phase: EphemeralSetupPhase;
  completed: boolean;
  /** @deprecated Use `completed`. */
  archived: boolean;
  errorCategory?: EphemeralStartError;
  failedStep?: EphemeralStartStepId;
  credentialWarning?: EphemeralCredentialWarning;
}

/** The stored request facts the derived status reads. A full row and the public record both fit. */
export interface EphemeralChildStatusRequest {
  status: EphemeralStartStatus | undefined;
  errorCategory?: StoredEphemeralStartError;
  failedStep?: StoredEphemeralStartStepId;
}

/** The stored setup facts the derived status reads. */
type EphemeralChildStatusSetup = Pick<
  Doc<'chatroom_ephemeralSetups'>,
  'copyCompletedAt' | 'deleteState' | 'credentialWarning'
>;

const NO_REQUEST: EphemeralChildStatusRequest = { status: undefined };
const NO_SETUP: EphemeralChildStatusSetup = {};

/** Derive the status fields from one child's stored room, setup and request. */
export function deriveEphemeralChildStatus(input: {
  chatroom: Doc<'chatroom_rooms'>;
  setup: EphemeralChildStatusSetup | null;
  request: EphemeralChildStatusRequest | null;
}): EphemeralChildStatus {
  const setup = input.setup ?? NO_SETUP;
  const request = input.request ?? NO_REQUEST;
  const completed = input.chatroom.status === 'completed';
  return {
    phase: deriveEphemeralPhase({
      requestStatus: request.status,
      copyCompletedAt: setup.copyCompletedAt,
      deleteState: setup.deleteState,
    }),
    completed,
    archived: completed,
    ...omitUndefined({
      errorCategory: activeEphemeralStartError(request.errorCategory),
      failedStep: activeEphemeralStartStepId(request.failedStep),
      credentialWarning: setup.credentialWarning,
    }),
  };
}

/** The one child view, derived from its stored facts. */
// fallow-ignore-next-line complexity
function buildEphemeralChild(input: {
  chatroom: Doc<'chatroom_rooms'>;
  setup: Doc<'chatroom_ephemeralSetups'> | null;
  request: Doc<'chatroom_ephemeralStartRequests'> | null;
  parent: Doc<'chatroom_rooms'> | null;
  hasUnread: boolean;
  branch: string | undefined;
  rememberedBranch: string | undefined;
  defaultBranch: string | undefined;
}): EphemeralChild {
  const { chatroom, setup, request, parent } = input;
  const cleanupState = deriveEphemeralCleanupState(setup?.deleteState);
  const ownSensitive = chatroom.sensitive === true;
  return {
    chatroomId: chatroom._id,
    type: 'ephemeral' as const,
    ...deriveEphemeralChildStatus({ chatroom, setup, request }),
    missingParent: parent === null,
    hasUnread: input.hasUnread,
    sensitive: ownSensitive,
    effectiveSensitive: ownSensitive || parent?.sensitive === true,
    createdAt: chatroom._creationTime,
    ...(chatroom.name === undefined ? {} : { name: chatroom.name }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    ...(input.rememberedBranch === undefined ? {} : { rememberedBranch: input.rememberedBranch }),
    ...(input.defaultBranch === undefined ? {} : { defaultBranch: input.defaultBranch }),
    ...(setup?.machineId === undefined ? {} : { machineId: setup.machineId }),
    ...(setup?.deleteError === undefined ? {} : { deleteError: setup.deleteError }),
    ...(cleanupState === undefined ? {} : { cleanupState }),
  };
}

/** Branch facts from the primary workspace read, ready for `buildEphemeralChild`. */
function primaryBranchFields(primary: PrimaryWorkspaceBranch | undefined): {
  branch: string | undefined;
  rememberedBranch: string | undefined;
  defaultBranch: string | undefined;
} {
  return {
    branch: primary?.branch,
    rememberedBranch: primary?.rememberedBranch,
    defaultBranch: primary?.defaultBranch,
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
    /** The parent main chatroom row, or null when the parent row is gone. */
    parent: Doc<'chatroom_rooms'> | null;
  }
): Promise<EphemeralChild> {
  const setup = await getEphemeralSetup(ctx, input.child._id);
  const request = await readStartRequest(ctx, setup);
  const primary = await readPrimaryWorkspaceBranch(ctx, input.child._id);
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
    parent: input.parent,
    hasUnread: unread?.hasUnread ?? false,
    ...primaryBranchFields(primary),
  });
}
