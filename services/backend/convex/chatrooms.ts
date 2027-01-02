import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { BACKEND_ERROR_CODES } from '../config/errorCodes';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { requireMachineOwner } from './auth/cli/machineAccess';
import { getSession, requireSession } from './auth/session';
import { normalizeChatroomType } from '../src/domain/entities/chatroom';
import { ephemeralCredentialWarningValidator } from '../src/domain/entities/ephemeral-start';
import {
  DEFAULT_TEAM_PRESET_ID,
  getTeamPreset,
  getTeamStructure,
} from '../src/domain/entities/team-presets';
import {
  completeEphemeralChatroom,
  retryCompletionCleanup,
} from '../src/domain/usecase/chatroom/complete-ephemeral-chatroom';
import { insertChatroomWithTeam } from '../src/domain/usecase/chatroom/create-chatroom';
import { createChatroomWithWorkspace } from '../src/domain/usecase/chatroom/create-chatroom-with-workspace';
import { createChatroomsForWorkingDirs } from '../src/domain/usecase/chatroom/create-chatrooms-for-working-dirs';
import {
  createEphemeralChatroom as createEphemeralChatroomUseCase,
  retryEphemeralChatroom as retryEphemeralChatroomUseCase,
} from '../src/domain/usecase/chatroom/create-ephemeral-chatroom';
import { deleteEphemeralChatroom as deleteEphemeralChatroomUseCase } from '../src/domain/usecase/chatroom/delete-ephemeral-chatroom';
import {
  ephemeralChildValidator,
  listedEphemeralChildValidator,
  readEphemeralChild,
} from '../src/domain/usecase/chatroom/ephemeral-child';
import {
  acknowledgeEphemeralDelete,
  failEphemeralDelete,
} from '../src/domain/usecase/chatroom/ephemeral-delete';
import {
  getEphemeralEligibility as getEphemeralEligibilityUseCase,
  getEphemeralSetup,
} from '../src/domain/usecase/chatroom/ephemeral-eligibility';
import {
  getChatroomLifecycleImpacts,
  disableScheduledPromptsForCompletion,
  restoreScheduledPromptsFromCompletion,
} from '../src/domain/usecase/chatroom/lifecycle-impacts';
import {
  filterMainChatrooms,
  listOwnedChatrooms,
  sortByLastActivity,
} from '../src/domain/usecase/chatroom/list-owned-chatrooms';
import { listOwnedEphemeralChildren as listOwnedEphemeralChildrenUseCase } from '../src/domain/usecase/chatroom/list-owned-ephemeral-children';
import { planObservationWrite } from '../src/domain/usecase/chatroom/plan-observation-write';
import { upsertReadCursor } from '../src/domain/usecase/chatroom/read-cursor';
import { registerEphemeralWorkspace } from '../src/domain/usecase/chatroom/register-ephemeral-workspace';
import {
  clearChatroomUnread,
  markChatroomUnread,
} from '../src/domain/usecase/chatroom/unread-status';
import { runBacklogItemInEphemeralChatroom as runBacklogItemUseCase } from '../src/domain/usecase/ephemeral-run/run-backlog-item-in-ephemeral-chatroom';
import { resolveActiveTeam } from '../src/domain/usecase/team/active-team-structure';
import { updateTeam as updateTeamUseCase } from '../src/domain/usecase/team/update-team';
import { readPrimaryWorkspaceBranch } from '../src/domain/usecase/workspace/read-primary-workspace-branch';

/** Creates a new chatroom with the given team configuration. */
export const create = mutation({
  args: {
    ...SessionIdArg,
    teamStructureId: v.optional(v.string()),
    /** @deprecated Legacy test/CLI input; never persisted on chatroom_rooms. */
    teamId: v.optional(v.string()),
    /** @deprecated Legacy input ignored; resolve through teamStructureId. */
    teamName: v.optional(v.string()),
    /** @deprecated Legacy input ignored; resolve through teamStructureId. */
    teamRoles: v.optional(v.array(v.string())),
    /** @deprecated Legacy input ignored; resolve through teamStructureId. */
    teamEntryPoint: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Validate session
    const auth = await requireSession(ctx, args.sessionId);

    const structure = getTeamStructure({
      teamId:
        args.teamStructureId ??
        (args.teamId && getTeamPreset(args.teamId) ? args.teamId : DEFAULT_TEAM_PRESET_ID),
    });

    return insertChatroomWithTeam(ctx, {
      ownerId: auth.userId,
      teamStructureId: structure.teamStructureId,
    });
  },
});

/**
 * Creates a chatroom and registers its first workspace in one transaction.
 * Validates team, machine ownership and working dir before any write.
 */
export const createWithWorkspace = mutation({
  args: {
    ...SessionIdArg,
    teamStructureId: v.string(),
    machineId: v.string(),
    workingDir: v.string(),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    // Checks the session and that the caller owns the machine.
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return createChatroomWithWorkspace(ctx, {
      ownerId: auth.userId,
      teamStructureId: args.teamStructureId,
      machineId: args.machineId,
      workingDir: args.workingDir,
    });
  },
});

/**
 * Creates one chatroom per working dir through the single creation use case. Owner check runs
 * once; the use case handles skip, dedupe and per-item failures. One transaction, so repeated or
 * concurrent clicks are idempotent (OCC). Never starts an agent.
 */
export const createManyWithWorkspace = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    workingDirs: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    // Checks the session and that the caller owns the machine, once for the whole batch.
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return createChatroomsForWorkingDirs(ctx, {
      ownerId: auth.userId,
      machineId: args.machineId,
      workingDirs: args.workingDirs,
    });
  },
});

/**
 * Route gate: resolves a raw `?id=` string to an owned chatroom.
 *
 * The argument is a string, not `v.id('chatroom_rooms')`, because a link minted
 * by another deployment can decode to a different local table. A typed
 * validator rejects such a value before this handler runs. Always answer
 * `not-found` for a missing, foreign, or non-chatroom row so the route can
 * explain the stale link and stop before any typed chatroom query runs.
 */
export const resolveId = query({
  args: {
    ...SessionIdArg,
    rawId: v.string(),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);

    const chatroomId = ctx.db.normalizeId('chatroom_rooms', args.rawId);
    if (chatroomId === null) {
      return { status: 'not-found' as const };
    }

    const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
    if (!chatroom || chatroom.ownerId !== auth.userId) {
      return { status: 'not-found' as const };
    }

    return { status: 'valid' as const, chatroomId };
  },
});

/** Returns a chatroom by ID. */
export const get = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access - returns chatroom directly
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return chatroom;
  },
});

/** Returns static team structure separately from runtime agent state. */
export const getTeamStructureForChatroom = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const resolved = await resolveActiveTeam(ctx, args.chatroomId);
    if (!resolved) return null;
    return resolved.structure;
  },
});

/**
 * Reports whether the first-open Trio to Trio v2 migration prompt applies.
 * The web must treat an undefined query result as loading, not eligible.
 */
export const getTrioMigrationOffer = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    if (chatroom.status !== 'active' || chatroom.trioMigrationAnsweredAt !== undefined) {
      return { eligible: false };
    }
    const resolved = await resolveActiveTeam(ctx, args.chatroomId);
    return { eligible: resolved?.structure.teamId === 'trio' };
  },
});

/**
 * Records an explicit dismissal of the Trio to Trio v2 migration prompt.
 * Idempotent: writes the answer only when it is absent.
 */
export const dismissTrioMigrationPrompt = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    if (chatroom.trioMigrationAnsweredAt === undefined) {
      await ctx.db.patch('chatroom_rooms', args.chatroomId, {
        trioMigrationAnsweredAt: Date.now(),
      });
    }
    return { answered: true as const };
  },
});

/**
 * The main rooms a user owns, most recent activity first, each carrying the
 * normalized type a stored row without one already means.
 */
async function mainChatroomsFor(ctx: QueryCtx, userId: Id<'users'>) {
  const chatrooms = sortByLastActivity(filterMainChatrooms(await listOwnedChatrooms(ctx, userId)));
  return chatrooms.map((chatroom) => ({
    ...chatroom,
    type: normalizeChatroomType(chatroom.type),
  }));
}

/**
 * Returns main chatrooms owned by the user, sorted by last activity, each with
 * its primary-workspace branch, remembered branch and default branch when known.
 */
// shares the authenticated listing prologue with listByUserWithStatus
// fallow-ignore-next-line code-duplication
export const listByUser = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args) => {
    // Validate session — return empty list for unauthenticated users
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];

    const chatrooms = await mainChatroomsFor(ctx, auth.userId);
    return await Promise.all(
      chatrooms.map(async (chatroom) => {
        const primary = await readPrimaryWorkspaceBranch(ctx, chatroom._id);
        return primary === undefined ? chatroom : { ...chatroom, ...primary };
      })
    );
  },
});

/** Returns main chatrooms owned by the user, enriched with agent presence, chat status, and unread indicators. */
export const listByUserWithStatus = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args) => {
    // Validate session — return empty list for unauthenticated users
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];

    // Fetch main chatrooms, most recent activity first
    const chatrooms = await mainChatroomsFor(ctx, auth.userId);

    // Fetch all favorites and read cursors for this user in parallel
    const [favorites, readCursors] = await Promise.all([
      ctx.db
        .query('chatroom_favorites')
        .withIndex('by_userId', (q) => q.eq('userId', auth.userId))
        .collect(),
      ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId', (q) => q.eq('userId', auth.userId))
        .collect(),
    ]);
    const favoriteIds = new Set(favorites.map((f) => f.chatroomId));
    const readCursorMap = new Map(readCursors.map((c) => [c.chatroomId.toString(), c.lastSeenAt]));

    // Fetch all participant data and compute statuses
    const chatroomsWithStatus = await Promise.all(
      chatrooms.map(async (chatroom) => {
        // Operational agents/chat status derive from the active team's
        // membership-filtered projection rows. Departed roles contribute
        // nothing, even if a pre-fix row still exists.
        const resolved = await resolveActiveTeam(ctx, chatroom._id);
        const structure = resolved?.structure ?? null;
        const memberRoles = structure
          ? new Set(structure.roles.map(({ role }) => role.toLowerCase()))
          : null;
        const statusRows = (
          await ctx.db
            .query('chatroom_agentRoleStatusReadModel')
            .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroom._id))
            .collect()
        ).filter((row) => !memberRoles || memberRoles.has(row.role.toLowerCase()));

        const agents = statusRows.map((row) => ({
          role: row.role,
          lastSeenAt: row.lastSeenAt ?? null,
        }));

        // Compute chatStatus from the operational rows.
        type ChatStatus = 'working' | 'active' | 'idle' | 'completed';
        let chatStatus: ChatStatus;
        if (chatroom.status === 'completed') {
          chatStatus = 'completed';
        } else if (statusRows.some((row) => row.status === 'working')) {
          chatStatus = 'working';
        } else if (
          statusRows.some(
            (row) =>
              row.status === 'waiting' || row.status === 'starting' || row.status === 'stopping'
          )
        ) {
          chatStatus = 'active';
        } else {
          chatStatus = 'idle';
        }

        // Check for unread messages (efficiently using read cursor)
        // Only check if user has a read cursor; otherwise all messages are "unread"
        const lastSeenAt = readCursorMap.get(chatroom._id.toString());
        let hasUnread = false;
        if (lastSeenAt !== undefined) {
          // Check if there's any message newer than the cursor
          // Use the chatroom index and filter by creation time
          const newerMessage = await ctx.db
            .query('chatroom_messages')
            .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroom._id))
            .order('desc')
            .first();
          hasUnread = newerMessage !== null && newerMessage._creationTime > lastSeenAt;
        } else {
          // No cursor means user has never opened this chatroom
          // Check if there are any messages at all
          const anyMessage = await ctx.db
            .query('chatroom_messages')
            .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroom._id))
            .first();
          hasUnread = anyMessage !== null;
        }

        return {
          ...chatroom,
          agents,
          chatStatus,
          isFavorite: favoriteIds.has(chatroom._id),
          hasUnread,
        };
      })
    );

    return chatroomsWithStatus;
  },
});

// ============================================================================
// EPHEMERAL CHATROOMS
// ============================================================================

/**
 * Returns one parent's ephemeral children, newest first, with the derived
 * setup phase. A deleted parent still returns its owned children with
 * `missingParent: true`, so each child can be deleted.
 */
export const listEphemeralChildren = query({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
  },
  returns: v.array(ephemeralChildValidator),
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];

    const parent = await ctx.db.get('chatroom_rooms', args.parentChatroomId);
    if (parent !== null && parent.ownerId !== auth.userId) {
      throw new ConvexError({
        code: 'ACCESS_DENIED',
        message: 'Access denied: You do not own this chatroom',
      });
    }

    const children = await ctx.db
      .query('chatroom_rooms')
      .withIndex('by_parentChatroomId', (q) => q.eq('parentChatroomId', args.parentChatroomId))
      .order('desc')
      .collect();
    const owned = children.filter((child) => child.ownerId === auth.userId);

    return await Promise.all(
      owned.map((child) => readEphemeralChild(ctx, { userId: auth.userId, child, parent }))
    );
  },
});

/**
 * Every ephemeral child the caller owns, newest first, each with its parent id.
 * One read serves the /app listing and the Cmd K switcher. `listByUser` stays
 * main-only.
 */
export const listOwnedEphemeralChildren = query({
  args: { ...SessionIdArg },
  returns: v.array(listedEphemeralChildValidator),
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];
    return await listOwnedEphemeralChildrenUseCase(ctx, auth.userId);
  },
});

/** Returns whether the palette command can start an ephemeral chatroom here. */
export const getEphemeralEligibility = query({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await getEphemeralEligibilityUseCase(ctx, {
      userId: auth.userId,
      parentChatroomId: args.parentChatroomId,
      now: Date.now(),
    });
  },
});

/**
 * Creates one ephemeral chatroom and its start request in one transaction.
 * Returns both ids as soon as the rows exist; readiness is watched separately.
 */
export const createEphemeralChatroom = mutation({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
    idempotencyKey: v.string(),
    runBacklogItemId: v.optional(v.id('chatroom_backlog')),
    /** The child's first user message, delivered once when setup becomes ready. */
    firstMessage: v.optional(v.string()),
    attachedCodeSketchDraftIds: v.optional(v.array(v.id('chatroom_codesketchDrafts'))),
    /** A selectable builtin team preset id. Absent inherits the parent active team. */
    teamPresetId: v.optional(v.string()),
    /** Absent inherits the parent selection; `none` writes no selection; an id selects one preset. */
    agentModelPresetId: v.optional(v.union(v.id('chatroom_agentModelPresets'), v.literal('none'))),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await createEphemeralChatroomUseCase(ctx, {
      userId: auth.userId,
      parentChatroomId: args.parentChatroomId,
      idempotencyKey: args.idempotencyKey,
      ...(args.runBacklogItemId === undefined ? {} : { runBacklogItemId: args.runBacklogItemId }),
      ...(args.firstMessage === undefined ? {} : { firstMessage: args.firstMessage }),
      ...(args.attachedCodeSketchDraftIds === undefined
        ? {}
        : { attachedCodeSketchDraftIds: args.attachedCodeSketchDraftIds }),
      ...(args.teamPresetId === undefined ? {} : { teamPresetId: args.teamPresetId }),
      ...(args.agentModelPresetId === undefined
        ? {}
        : { agentModelPresetId: args.agentModelPresetId }),
      now: Date.now(),
    });
  },
});

/** Starts a new setup for the same child. Any non-failed phase returns the current request. */
export const retryEphemeralChatroom = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await retryEphemeralChatroomUseCase(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
      now: Date.now(),
    });
  },
});

/**
 * Queue or send one backlog item into an existing ephemeral child. A ready
 * child sends at once; a preparing or starting child sends when its setup
 * becomes ready.
 */
export const runBacklogItemInEphemeralChatroom = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    backlogItemId: v.id('chatroom_backlog'),
  },
  returns: v.object({
    status: v.union(v.literal('sent'), v.literal('queued'), v.literal('already-sent')),
  }),
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await runBacklogItemUseCase(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
      backlogItemId: args.backlogItemId,
      now: Date.now(),
    });
  },
});

/**
 * Deletes one ephemeral chatroom. The chatroom shows `deleting` until the host
 * finishes; the acknowledgement removes the rows.
 */
export const deleteEphemeralChatroom = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await deleteEphemeralChatroomUseCase(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
      now: Date.now(),
    });
  },
});

/**
 * Host-only: the workspace copy finished for one setup. A setup that was
 * deleted first makes this a no-op. The copy host comes from the claimed
 * request. The registration result tells the host whether to finish ready.
 */
export const writeEphemeralWorkspaceCopied = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    /**
     * The absolute host path of the copied directory. The host reports it so
     * the source machine's daemon can run the child's agents in the copy.
     */
    workingDir: v.string(),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const setup = await getEphemeralSetup(ctx, args.chatroomId);
    if (setup === null) {
      return { ok: true as const, ignored: true as const, registered: false as const };
    }
    // A late copy must not revive a completed child or a queued cleanup.
    if (chatroom.status === 'completed' || setup.deleteState !== undefined) {
      return { ok: true as const, ignored: true as const, registered: false as const };
    }

    const request =
      setup.startRequestId === undefined
        ? null
        : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
    const copyHostId = request?.hostId ?? setup.copyHostId;
    const staleCopyHostIds = (setup.staleCopyHostIds ?? []).filter(
      (hostId) => hostId !== copyHostId
    );
    const now = Date.now();
    await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
      copyCompletedAt: setup.copyCompletedAt ?? now,
      ...(copyHostId === undefined ? {} : { copyHostId }),
      staleCopyHostIds: staleCopyHostIds.length > 0 ? staleCopyHostIds : undefined,
      updatedAt: now,
    });
    const registration = await registerEphemeralWorkspace(ctx, {
      chatroomId: args.chatroomId,
      sourceMachineId: setup.sourceMachineId,
      workingDir: args.workingDir,
    });
    return { ok: true as const, registered: registration.registered };
  },
});

/**
 * Host-only: record the one credential warning the nested row can show. A
 * setup that was deleted first makes this a no-op. `undefined` clears it.
 */
export const writeEphemeralCredentialWarning = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    warning: v.optional(ephemeralCredentialWarningValidator),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const setup = await getEphemeralSetup(ctx, args.chatroomId);
    if (setup === null) return { ok: true as const, ignored: true as const };
    await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
      credentialWarning: args.warning,
      updatedAt: Date.now(),
    });
    return { ok: true as const };
  },
});

/** Host-only: the copied workspace folder is gone. Delete the rows. */
export const writeEphemeralDeleteAcknowledged = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    hostId: v.string(),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await acknowledgeEphemeralDelete(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
      hostId: args.hostId,
      now: Date.now(),
    });
  },
});

/** Host-only: the delete failed; record a reason the nested row can show. */
export const writeEphemeralDeleteFailed = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    hostId: v.string(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    await failEphemeralDelete(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
      hostId: args.hostId,
      reason: args.reason,
      now: Date.now(),
    });
    return { ok: true as const };
  },
});

/**
 * Marks a chatroom active. On a completed main chatroom, this also restores
 * the scheduled prompts that completion disabled in the same transaction.
 * A repeat request on an active room changes nothing. An ephemeral child is
 * refused.
 */
export const updateStatus = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    status: v.literal('active'),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    if (normalizeChatroomType(chatroom.type) === 'ephemeral') {
      throw new ConvexError({
        code: BACKEND_ERROR_CODES.CONFLICT,
        message: 'An ephemeral chatroom cannot be marked as current',
      });
    }
    if (chatroom.status === 'active') return;
    const now = Date.now();
    await restoreScheduledPromptsFromCompletion(ctx, args.chatroomId, now);
    await ctx.db.patch('chatroom_rooms', args.chatroomId, { status: args.status });
  },
});

/**
 * Returns lifecycle impacts for completing a chatroom (e.g. how many scheduled
 * prompts will be disabled). Extensible via LifecycleAction union.
 */
export const getLifecycleImpacts = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    /** `archive` is the deprecated alias kept for older webapp bundles. */
    action: v.union(v.literal('archive'), v.literal('complete')),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const impacts = await getChatroomLifecycleImpacts(ctx, {
      chatroomId: args.chatroomId,
      action: 'complete',
    });
    // Echo the value the caller sent, so an older webapp keeps its typed shape.
    return { action: args.action, impacts };
  },
});

const completeChatroomArgs = {
  ...SessionIdArg,
  chatroomId: v.id('chatroom_rooms'),
  /** Refuse a main chatroom before any write. Set by `chatroom complete`. */
  ephemeralOnly: v.optional(v.boolean()),
};

/**
 * Atomically completes a chatroom: disables all active scheduled prompts
 * and marks the chatroom as completed. An ephemeral child also stops its
 * agents and retires its copied workspace through the host cleanup queue.
 *
 * `ephemeralOnly` refuses a main chatroom before any write. `cleanup` reports
 * the workspace cleanup state of an ephemeral completion; it is null when no
 * new completion work ran (a repeat or a main-room completion).
 */
async function completeChatroomHandler(
  ctx: MutationCtx,
  args: {
    sessionId: string;
    chatroomId: Id<'chatroom_rooms'>;
    ephemeralOnly?: boolean | undefined;
  },
  access: Awaited<ReturnType<typeof requireChatroomAccess>>
) {
  const { chatroom } = access;
  const type = normalizeChatroomType(chatroom.type);
  if (args.ephemeralOnly === true && type === 'main') {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.CHATROOM_NOT_EPHEMERAL,
      message: 'The chatroom is not ephemeral',
    });
  }
  if (chatroom.status === 'completed') {
    return { success: true, disabledPromptCount: 0, cleanup: null };
  }
  const now = Date.now();
  const disabledPromptCount = await disableScheduledPromptsForCompletion(ctx, args.chatroomId, now);
  if (type === 'ephemeral') {
    const { cleanup } = await completeEphemeralChatroom(ctx, {
      userId: chatroom.ownerId,
      chatroomId: args.chatroomId,
      now,
    });
    return { success: true, disabledPromptCount, cleanup };
  }
  await ctx.db.patch('chatroom_rooms', args.chatroomId, { status: 'completed' });
  return { success: true, disabledPromptCount, cleanup: null };
}

/**
 * Complete a chatroom. The wrapper runs the access check, then delegates to the
 * one shared `completeChatroomHandler`.
 */
export const complete = mutation({
  args: completeChatroomArgs,
  handler: async (ctx, args) => {
    const access = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return completeChatroomHandler(ctx, args, access);
  },
});

/** @deprecated Use `complete`. Kept so older webapp bundles keep working. */
export const archive = mutation({
  args: completeChatroomArgs,
  handler: async (ctx, args) => {
    const access = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return completeChatroomHandler(ctx, args, access);
  },
});

const retryCleanupArgs = {
  ...SessionIdArg,
  chatroomId: v.id('chatroom_rooms'),
};

/** Retries the host workspace cleanup of a completed ephemeral child. */
async function retryCleanupHandler(
  ctx: MutationCtx,
  args: { sessionId: string; chatroomId: Id<'chatroom_rooms'> },
  auth: Awaited<ReturnType<typeof requireSession>>
) {
  return await retryCompletionCleanup(ctx, {
    userId: auth.userId,
    chatroomId: args.chatroomId,
    now: Date.now(),
  });
}

/** Retry the host cleanup. The wrapper authenticates, then shares `retryCleanupHandler`. */
export const retryEphemeralCompletionCleanup = mutation({
  args: retryCleanupArgs,
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return retryCleanupHandler(ctx, args, auth);
  },
});

/** @deprecated Use `retryEphemeralCompletionCleanup`. Kept so older webapp bundles keep working. */
export const retryEphemeralArchiveCleanup = mutation({
  args: retryCleanupArgs,
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return retryCleanupHandler(ctx, args, auth);
  },
});

const assignmentTokenValidator = v.object({
  teamStructureId: v.string(),
  updatedAt: v.number(),
});

/**
 * Updates the team configuration (roles, entry point) for an existing chatroom.
 *
 * `confirmation` defaults to `explicit` for clients that predate the guarded
 * switch. A real switch records the previous team's stop and activates the new
 * team; the physical stop completes on the daemon's shutdown fact.
 */
export const updateTeam = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    teamStructureId: v.string(),
    confirmation: v.optional(
      v.union(v.literal('if-idle'), v.literal('confirmed'), v.literal('explicit'))
    ),
    expectedTeam: v.optional(v.union(assignmentTokenValidator, v.null())),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    const structure = getTeamStructure({ teamId: args.teamStructureId });
    const teamRoles = structure.roles.map((role) => role.role);
    const teamEntryPoint = structure.entryPoint;

    if (teamRoles.length === 0) {
      throw new ConvexError({ code: 'TEAM_REQUIRED', message: 'Team must have at least one role' });
    }

    if (teamEntryPoint && !teamRoles.includes(teamEntryPoint)) {
      throw new ConvexError(
        `Entry point '${teamEntryPoint}' must be one of the team roles: ${teamRoles.join(', ')}`
      );
    }

    return await updateTeamUseCase(ctx, {
      chatroomId: args.chatroomId,
      userId: session.userId,
      teamStructureId: structure.teamStructureId,
      confirmation: args.confirmation ?? 'explicit',
      ...(args.expectedTeam === undefined ? {} : { expectedTeam: args.expectedTeam }),
    });
  },
});

/** Sets the owner's persistent sensitive mark on one main or ephemeral chatroom. */
export const setSensitive = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    sensitive: v.boolean(),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access.
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    await ctx.db.patch('chatroom_rooms', args.chatroomId, { sensitive: args.sensitive });
    return { sensitive: args.sensitive };
  },
});

/** Sets a custom display name for a chatroom. */
export const rename = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Trim and validate name
    const trimmedName = args.name.trim();
    if (trimmedName.length === 0) {
      throw new Error('Chatroom name cannot be empty');
    }
    if (trimmedName.length > 100) {
      throw new Error('Chatroom name cannot exceed 100 characters');
    }

    await ctx.db.patch('chatroom_rooms', args.chatroomId, { name: trimmedName });
    return { success: true, name: trimmedName };
  },
});

// ============================================================================
// FAVORITES
// ============================================================================

/** Toggles the favorite status of a chatroom for the current user. */
export const toggleFavorite = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Check if favorite already exists
    const existing = await ctx.db
      .query('chatroom_favorites')
      .withIndex('by_userId_chatroomId', (q) =>
        q.eq('userId', session.userId).eq('chatroomId', args.chatroomId)
      )
      .first();

    if (existing) {
      // Remove favorite
      await ctx.db.delete('chatroom_favorites', existing._id);
      return { isFavorite: false };
    }

    // Add favorite
    await ctx.db.insert('chatroom_favorites', {
      chatroomId: args.chatroomId,
      userId: session.userId,
      createdAt: Date.now(),
    });
    return { isFavorite: true };
  },
});

// ============================================================================
// READ CURSORS (for unread indicators)
// ============================================================================

/** Skip cursor writes when already fresh — reduces OCC conflicts on hot paths. */
const MARK_AS_READ_MIN_INTERVAL_MS = 20_000;

/** Updates the user's read cursor for a chatroom to the current timestamp. */
export const markAsRead = mutation({
  args: {
    sessionId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    const unreadStatus = await ctx.db
      .query('chatroom_unreadStatus')
      .withIndex('by_userId_chatroomId', (q) =>
        q.eq('userId', session.userId).eq('chatroomId', args.chatroomId)
      )
      .first();

    // Advance the cursor for pending reads, even within the throttle interval.
    const wrote = await upsertReadCursor(ctx, {
      chatroomId: args.chatroomId,
      userId: session.userId,
      now: Date.now(),
      ...(unreadStatus?.hasUnread ? {} : { minIntervalMs: MARK_AS_READ_MIN_INTERVAL_MS }),
    });
    if (!wrote) return;

    // Clear materialized unread status
    await clearChatroomUnread(ctx, args.chatroomId, session.userId);
  },
});

/** Marks a chatroom as unread for the owner (e.g. sidebar "Mark as Unread"). Does not change read cursor. */
export const markAsUnread = mutation({
  args: {
    sessionId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    await markChatroomUnread(ctx, args.chatroomId, session.userId, false);
  },
});

/** Returns the IDs of chatrooms that the authenticated user has favorited. */
export const listFavoriteIds = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];

    const favorites = await ctx.db
      .query('chatroom_favorites')
      .withIndex('by_userId', (q) => q.eq('userId', auth.userId))
      .collect();

    return favorites.map((f) => f.chatroomId as string);
  },
});

export type UnreadStatusRow = {
  chatroomId: string;
  hasUnread: boolean;
  hasUnreadHandoff: boolean;
  /** Server time of the last done event. Absent when none. */
  handoffEventAt?: number;
};

/** Returns unread status (has messages newer than read cursor) for each chatroom the user owns. */
export const listUnreadStatus = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args): Promise<UnreadStatusRow[]> => {
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) return [];

    // Try materialized unread status first (single query, no N+1)
    const materializedStatus = await ctx.db
      .query('chatroom_unreadStatus')
      .withIndex('by_userId', (q) => q.eq('userId', auth.userId))
      .collect();

    if (materializedStatus.length > 0) {
      return materializedStatus.map((s) => ({
        chatroomId: s.chatroomId as string,
        hasUnread: s.hasUnread,
        hasUnreadHandoff: s.hasUnreadHandoff,
        ...(s.handoffEventAt === undefined ? {} : { handoffEventAt: s.handoffEventAt }),
      }));
    }

    // Fallback: compute from message scans (migration safety)
    const [chatrooms, readCursors] = await Promise.all([
      listOwnedChatrooms(ctx, auth.userId),
      ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId', (q) => q.eq('userId', auth.userId))
        .collect(),
    ]);

    const readCursorMap = new Map(readCursors.map((c) => [c.chatroomId.toString(), c.lastSeenAt]));

    const unreadStatus = await Promise.all(
      chatrooms.map(async (chatroom) => {
        const lastSeenAt = readCursorMap.get(chatroom._id.toString());
        let hasUnread = false;
        let hasUnreadHandoff = false;

        const recentMessages = await ctx.db
          .query('chatroom_messages')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroom._id))
          .order('desc')
          .take(10);

        if (lastSeenAt !== undefined) {
          hasUnread = recentMessages.some((msg) => msg._creationTime > lastSeenAt);
          if (hasUnread) {
            hasUnreadHandoff = recentMessages.some(
              (msg) =>
                msg._creationTime > lastSeenAt &&
                msg.type === 'handoff' &&
                msg.targetRole?.toLowerCase() === 'user'
            );
          }
        } else {
          hasUnread = recentMessages.length > 0;
          if (hasUnread) {
            hasUnreadHandoff = recentMessages.some(
              (msg) => msg.type === 'handoff' && msg.targetRole?.toLowerCase() === 'user'
            );
          }
        }

        return { chatroomId: chatroom._id as string, hasUnread, hasUnreadHandoff };
      })
    );

    return unreadStatus;
  },
});

export const recordChatroomObservation = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    /** When true, also updates `lastRefreshedAt` to trigger an immediate daemon sync. */
    refresh: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireSession(ctx, args.sessionId);

    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    if (!chatroom) {
      throw new ConvexError({ code: 'CHATROOM_NOT_FOUND', message: 'Chatroom not found' });
    }

    const now = Date.now();

    // Check if observation record exists for this chatroom
    const existing = await ctx.db
      .query('chatroom_observation')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', args.chatroomId))
      .first();

    const plan = planObservationWrite(existing, now, args.refresh === true);
    if (plan === null) return;

    if (existing) {
      await ctx.db.patch('chatroom_observation', existing._id, plan);
    } else {
      await ctx.db.insert('chatroom_observation', { chatroomId: args.chatroomId, ...plan });
    }
  },
});
