/**
 * Create and retry an ephemeral chatroom.
 *
 * Create is one transaction: the chatroom row, its team assignment, standing
 * instruction snapshot and agent model preset selection (each inherited or
 * chosen), its setup facts and the slice 4 start request either all commit or
 * none. The call returns the chatroom id and the request id at once; readiness
 * takes minutes and is watched through the request.
 *
 * A repeat call with the same `(user, idempotencyKey)` returns the stored ids.
 * A retry reuses the same chatroom and setup row and replaces the request.
 */

import { isSelectableTeamPresetId } from '@workspace/shared/domain/team-kind';
import { ConvexError } from 'convex/values';

import { cleanupHostsFor } from './delete-ephemeral-chatroom';
import { getEphemeralEligibility, getEphemeralSetup } from './ephemeral-eligibility';
import { resolveMainParentChatroom } from './resolve-main-parent-chatroom';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  defaultEphemeralName,
  deriveEphemeralPhase,
  type EphemeralAgentModelPresetChoice,
} from '../../entities/chatroom';
import { parseFirstMessage } from '../../entities/ephemeral-first-message';
import {
  EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH,
  isValidIdempotencyKey,
} from '../../entities/ephemeral-start';
import { getActiveStandingInstructions } from '../../entities/standing-instructions';
import { getTeamStructure } from '../../entities/team-presets';
import {
  copyPresetSelection,
  deletePresetSelectionsForChatroom,
  presetFitsScope,
  upsertPresetSelection,
} from '../agent/agent-model-presets';
import { validateAttachedBacklogItems } from '../backlog/attached-backlog-items';
import { resolveAttachedCodeSketches } from '../codesketch/attach-codesketch';
import { requestEphemeralStart } from '../ephemeral-start/request';
import {
  inheritedTeamRoomFields,
  resolveInheritedTeamAssignment,
  upsertActiveTeamStructure,
  type InheritedTeamAssignment,
} from '../team/active-team-structure';
import { deleteChatroomWorkspaceRows } from '../workspace/delete-chatroom-workspace-rows';

type SetupRow = Doc<'chatroom_ephemeralSetups'>;

/** The preset choice: a named preset, or `none` for no selection row. */
export type AgentModelPresetChoice = Id<'chatroom_agentModelPresets'> | 'none';

export interface CreateEphemeralChatroomInput {
  userId: Id<'users'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  idempotencyKey: string;
  /** When present, the child runs this item once its setup is ready. */
  runBacklogItemId?: Id<'chatroom_backlog'> | undefined;
  /** When present, the child's first user message, delivered once its setup is ready. */
  firstMessage?: string | undefined;
  attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[] | undefined;
  /** A selectable builtin team preset id. Absent inherits the parent active team. */
  teamPresetId?: string | undefined;
  /**
   * `'none'` writes no selection; an id selects one preset; absent inherits the
   * parent row. The setup row records whether the call inherited or chose.
   */
  agentModelPresetId?: AgentModelPresetChoice | undefined;
  now: number;
}

export interface CreateEphemeralChatroomResult {
  chatroomId: Id<'chatroom_rooms'>;
  startRequestId: Id<'chatroom_ephemeralStartRequests'>;
}

function validationError(
  message: string,
  fields: string[]
): ConvexError<{
  code: string;
  message: string;
  fields: string[];
}> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.VALIDATION_ERROR, message, fields });
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

function accessDenied(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.ACCESS_DENIED,
    message: 'Access denied: You do not own this chatroom',
  });
}

function chatroomNotFound(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.CHATROOM_NOT_FOUND,
    message: 'Chatroom not found',
  });
}

/** Load a chatroom the caller owns and reject another owner's row. */
export async function requireOwnedChatroom(
  ctx: MutationCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_rooms'>> {
  const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
  if (chatroom !== null && chatroom.ownerId !== userId) throw accessDenied();
  if (chatroom === null) throw chatroomNotFound();
  return chatroom;
}

/** A deterministic, unique request key for one create or retry attempt. */
function requestKeyFor(chatroomId: Id<'chatroom_rooms'>, now: number): string {
  return `ephemeral-chatroom:${chatroomId}:${now}`;
}

type InheritedStandingInstructionFields = Pick<
  Doc<'chatroom_rooms'>,
  'standingInstructions' | 'standingInstructionsEnabled' | 'standingInstructionsTitle'
>;

/**
 * The child's create-time standing instruction fields, or nothing to copy.
 *
 * The active predicate trims the content, so the child stores exactly what task
 * delivery injects. A disabled, blank, or absent parent instruction copies
 * nothing. A present title is trimmed and copied only when it is not empty, so
 * an older parent without a title yields no title field.
 */
function inheritedStandingInstructionFields(
  parent: Doc<'chatroom_rooms'>
): InheritedStandingInstructionFields {
  const content = getActiveStandingInstructions(parent);
  if (content === null) return {};
  const title = parent.standingInstructionsTitle?.trim();
  return {
    standingInstructions: content,
    standingInstructionsEnabled: true,
    ...(title ? { standingInstructionsTitle: title } : {}),
  };
}

async function resolveCreateTeamAssignment(
  ctx: MutationCtx,
  parentChatroomId: Id<'chatroom_rooms'>,
  teamPresetId: string | undefined
): Promise<InheritedTeamAssignment> {
  if (teamPresetId === undefined)
    return await resolveInheritedTeamAssignment(ctx, parentChatroomId);
  if (!isSelectableTeamPresetId(teamPresetId)) {
    throw validationError('teamPresetId must be a selectable team preset', ['teamPresetId']);
  }
  return {
    teamStructureId: getTeamStructure({ teamId: teamPresetId }).teamStructureId,
    persistedRoles: undefined,
    persistedEntryPoint: undefined,
  };
}

type CreatePresetWrite =
  | { kind: 'inherit' }
  | { kind: 'none' }
  | { kind: 'preset'; presetId: Id<'chatroom_agentModelPresets'> };

async function resolveCreatePresetWrite(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>;
    sourceMachineId: string;
    effectiveTeamKind: string;
    agentModelPresetId: AgentModelPresetChoice | undefined;
  }
): Promise<CreatePresetWrite> {
  if (args.agentModelPresetId === undefined) return { kind: 'inherit' };
  if (args.agentModelPresetId === 'none') return { kind: 'none' };
  const preset = await ctx.db.get('chatroom_agentModelPresets', args.agentModelPresetId);
  if (
    !presetFitsScope(
      preset,
      { teamId: args.effectiveTeamKind, machineId: args.sourceMachineId },
      args.userId
    )
  ) {
    throw validationError(
      'agentModelPresetId must be an owned preset for the child team kind and source machine',
      ['agentModelPresetId']
    );
  }
  return { kind: 'preset', presetId: preset._id };
}

/**
 * Accept one ephemeral chatroom create. The same `(userId, idempotencyKey)`
 * returns the existing row and request and inserts nothing.
 */
// fallow-ignore-next-line complexity
export async function createEphemeralChatroom(
  ctx: MutationCtx,
  input: CreateEphemeralChatroomInput
): Promise<CreateEphemeralChatroomResult> {
  const idempotencyKey = input.idempotencyKey.trim();
  if (!isValidIdempotencyKey(idempotencyKey)) {
    throw validationError(
      `idempotencyKey must be between 1 and ${EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      ['idempotencyKey']
    );
  }

  const existing = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_userId_idempotencyKey', (q) =>
      q.eq('userId', input.userId).eq('idempotencyKey', idempotencyKey)
    )
    .first();
  if (existing !== null) {
    const chatroom = await ctx.db.get('chatroom_rooms', existing.chatroomId);
    if (existing.startRequestId !== undefined && chatroom !== null) {
      return { chatroomId: existing.chatroomId, startRequestId: existing.startRequestId };
    }
    // A half-written row cannot exist inside one transaction. Treat a row whose
    // chatroom vanished as removable, and never create a second child silently.
    if (chatroom === null) {
      await deletePresetSelectionsForChatroom(ctx, existing.chatroomId);
      await ctx.db.delete('chatroom_ephemeralSetups', existing._id);
    } else {
      throw conflict('The ephemeral chatroom setup is incomplete. Delete it, then try again.');
    }
  }

  // Resolve the addressed chatroom to the main chatroom that acts as its
  // parent. An owned main chatroom resolves to itself; an owned ephemeral
  // chatroom resolves to its stored main parent. Refuse every other address
  // before any write.
  const lookup = await resolveMainParentChatroom(ctx, {
    userId: input.userId,
    chatroomId: input.parentChatroomId,
  });
  if (lookup.status === 'missing') throw chatroomNotFound();
  if (lookup.status === 'not-owned') throw accessDenied();
  if (lookup.status === 'no-main-parent') {
    throw validationError('An ephemeral chatroom cannot be a parent', ['parentChatroomId']);
  }
  const parent = lookup.parent;
  if (input.runBacklogItemId !== undefined) {
    // Refuse a missing, foreign, closed or deleted item before any write.
    await validateAttachedBacklogItems(ctx, parent._id, [input.runBacklogItemId]);
  }

  const firstMessage = parseFirstMessage(input.firstMessage);
  if (firstMessage.status === 'blank') {
    throw validationError('firstMessage must not be empty', ['firstMessage']);
  }
  const attachedCodesketches = await resolveAttachedCodeSketches(ctx, {
    draftIds: input.attachedCodeSketchDraftIds,
    userId: input.userId,
  });
  const firstMessageContent =
    firstMessage.status === 'ok'
      ? firstMessage.content
      : attachedCodesketches?.[0]
        ? attachedCodesketches[0].name
        : undefined;

  // Resolve the team choice before any write. An absent choice inherits the
  // parent active team; a chosen preset writes its structure id.
  const teamAssignment = await resolveCreateTeamAssignment(ctx, parent._id, input.teamPresetId);
  const effectiveTeamKind = getTeamStructure({ teamId: teamAssignment.teamStructureId }).teamId;

  const eligibility = await getEphemeralEligibility(ctx, {
    userId: input.userId,
    parentChatroomId: parent._id,
    now: input.now,
  });
  if (!eligibility.eligible) {
    throw conflict(`The ephemeral chatroom cannot start: ${eligibility.reason ?? 'unavailable'}`);
  }
  if (
    eligibility.targetHostId === undefined ||
    eligibility.sourceMachineId === undefined ||
    eligibility.sourceWorkingDir === undefined
  ) {
    throw conflict('The ephemeral chatroom cannot start: the workspace host is not bound');
  }

  // The preset choice needs the parent source machine, so it resolves after
  // eligibility and still before the first write.
  const presetWrite = await resolveCreatePresetWrite(ctx, {
    userId: input.userId,
    sourceMachineId: eligibility.sourceMachineId,
    effectiveTeamKind,
    agentModelPresetId: input.agentModelPresetId,
  });

  const chatroomId = await ctx.db.insert('chatroom_rooms', {
    status: 'active',
    ownerId: input.userId,
    type: 'ephemeral',
    parentChatroomId: parent._id,
    name: defaultEphemeralName(parent.name, input.now),
    ...inheritedTeamRoomFields(teamAssignment),
    ...inheritedStandingInstructionFields(parent),
  });

  // The child stores its create-time team assignment. This mutation is one
  // transaction, so a later failure in this call rolls this write back too.
  await upsertActiveTeamStructure(ctx, {
    chatroomId,
    teamStructureId: teamAssignment.teamStructureId,
    updatedBy: input.userId,
    now: input.now,
  });

  if (presetWrite.kind === 'inherit') {
    // Inherit copies the parent's active selection as a snapshot: a later parent
    // change never reaches the child.
    await copyPresetSelection(ctx, {
      sourceChatroomId: parent._id,
      chatroomId,
      now: input.now,
    });
  } else if (presetWrite.kind === 'preset') {
    // A chosen preset writes one selection row, also a create-time snapshot.
    await upsertPresetSelection(ctx, {
      chatroomId,
      userId: input.userId,
      presetId: presetWrite.presetId,
      now: input.now,
    });
  }
  // 'none' writes no selection row.

  const presetChoice: EphemeralAgentModelPresetChoice =
    presetWrite.kind === 'inherit' ? 'inherit' : 'chosen';
  const setupId = await ctx.db.insert('chatroom_ephemeralSetups', {
    chatroomId,
    parentChatroomId: parent._id,
    userId: input.userId,
    idempotencyKey,
    agentModelPresetChoice: presetChoice,
    sourceMachineId: eligibility.sourceMachineId,
    sourceWorkingDir: eligibility.sourceWorkingDir,
    ...(input.runBacklogItemId === undefined
      ? {}
      : { runBacklogItemId: input.runBacklogItemId, runRequestedAt: input.now }),
    ...(firstMessageContent !== undefined
      ? {
          firstMessageContent,
          firstMessageRequestedAt: input.now,
          ...(attachedCodesketches?.length
            ? { firstMessageCodesketches: attachedCodesketches }
            : {}),
        }
      : {}),
    createdAt: input.now,
    updatedAt: input.now,
  });

  const request = await requestEphemeralStart(ctx, {
    userId: input.userId,
    idempotencyKey: requestKeyFor(chatroomId, input.now),
    targetHostId: eligibility.targetHostId,
    now: input.now,
  });

  await ctx.db.patch('chatroom_ephemeralSetups', setupId, {
    startRequestId: request.requestId,
    updatedAt: input.now,
  });

  return { chatroomId, startRequestId: request.requestId };
}

/** Resolve a setup row and require the caller owns its ephemeral chatroom. */
export async function requireOwnedEphemeralSetup(
  ctx: MutationCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroom: Doc<'chatroom_rooms'>; setup: SetupRow }> {
  const chatroom = await requireOwnedChatroom(ctx, userId, chatroomId);
  if (chatroom.type !== 'ephemeral') {
    throw validationError('The chatroom is not ephemeral', ['chatroomId']);
  }
  const setup = await getEphemeralSetup(ctx, chatroomId);
  if (setup === null) {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.CONFLICT,
      message: 'The ephemeral chatroom has no setup record',
    });
  }
  return { chatroom, setup };
}

/**
 * Start one new setup for the same chatroom. Only a failed phase retries; any
 * other phase returns the current request id and creates nothing. A retry keeps
 * every run field, including a pending marker, so a pending run dispatches on
 * the next ready transition.
 */
// fallow-ignore-next-line complexity
export async function retryEphemeralChatroom(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<{ startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
  const { setup } = await requireOwnedEphemeralSetup(ctx, input.userId, input.chatroomId);
  if (setup.deleteState !== undefined) {
    throw conflict('The ephemeral chatroom is being deleted');
  }

  const current =
    setup.startRequestId === undefined
      ? null
      : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  const phase = deriveEphemeralPhase({
    requestStatus: current?.status,
    copyCompletedAt: setup.copyCompletedAt,
    deleteState: setup.deleteState,
  });
  if (current !== null && phase !== 'failed') {
    return { startRequestId: current._id };
  }
  // A setup can lose its request after retention. When a copy is recorded,
  // refuse the retry instead of starting a second one.
  if (setup.copyCompletedAt !== undefined && phase !== 'failed') {
    throw conflict(
      'The ephemeral chatroom already has a copied workspace; delete it before retrying'
    );
  }

  const eligibility = await getEphemeralEligibility(ctx, {
    userId: input.userId,
    parentChatroomId: setup.parentChatroomId,
    now: input.now,
  });
  if (
    !eligibility.eligible ||
    eligibility.targetHostId === undefined ||
    eligibility.sourceMachineId === undefined ||
    eligibility.sourceWorkingDir === undefined
  ) {
    throw conflict(`The ephemeral chatroom cannot restart: ${eligibility.reason ?? 'unavailable'}`);
  }

  // Keep every host that may hold an earlier folder as a cleanup obligation
  // before the old request and copy facts are replaced.
  const staleCopyHostIds = await cleanupHostsFor(ctx, setup);

  const request = await requestEphemeralStart(ctx, {
    userId: input.userId,
    idempotencyKey: requestKeyFor(input.chatroomId, input.now),
    targetHostId: eligibility.targetHostId,
    now: input.now,
  });

  // The new attempt must register its own copied workspace.
  await deleteChatroomWorkspaceRows(ctx, input.chatroomId);

  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    startRequestId: request.requestId,
    sourceMachineId: eligibility.sourceMachineId,
    sourceWorkingDir: eligibility.sourceWorkingDir,
    copyCompletedAt: undefined,
    copyHostId: undefined,
    staleCopyHostIds: staleCopyHostIds.length > 0 ? staleCopyHostIds : undefined,
    // A stale warning must never describe the new attempt.
    credentialWarning: undefined,
    updatedAt: input.now,
  });

  return { startRequestId: request.requestId };
}
