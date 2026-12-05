/**
 * Breakout rooms: the Convex surface for the user lifecycle, the parent's list and indicator,
 * the room context, and the daemon runtime functions.
 *
 * Auth lives here (`requireChatroomAccess` / `requireMachineOwner`); the rules live in
 * `src/domain/usecase/breakout/*`. Every function takes `SessionIdArg`.
 */
import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx } from './_generated/server';
import {
  getChatroomAccess,
  rejectBreakoutSession,
  requireChatroomAccess,
} from './auth/chatroomAccess';
import { BACKEND_ERROR_CODES, type BackendError } from '../config/errorCodes';
import { requireMachineOwner } from './auth/cli/machineAccess';
import {
  isBreakoutProvisioningStalled,
  breakoutCredentialKindValidator,
  breakoutProviderValidator,
  type BreakoutProvider,
} from '../src/domain/entities/breakout-room';
import { markBreakoutAttentionSeen } from '../src/domain/usecase/breakout/breakout-attention';
import {
  countBreakoutAttention,
  listBreakoutRoomRows,
  listRetiredBreakoutRoomRows,
  loadBreakoutRoomContext,
} from '../src/domain/usecase/breakout/breakout-read-model';
import { writeBreakoutRuntimeReport as writeBreakoutRuntimeReportUseCase } from '../src/domain/usecase/breakout/breakout-runtime-report';
import {
  assertBreakoutAvailable,
  createBreakoutRoom as createBreakoutRoomUseCase,
  resolveBreakoutAvailability,
} from '../src/domain/usecase/breakout/create-breakout-room';
import {
  retireBreakoutRoom,
  revokeBreakoutSessions,
} from '../src/domain/usecase/breakout/retire-breakout-room';
import { enqueueMachineCommand } from '../src/domain/usecase/machine/enqueue-machine-command';

const breakoutProvisioningStepValidator = v.union(
  v.literal('seeding'),
  v.literal('pulling_image'),
  v.literal('starting_container')
);

const breakoutRuntimeReportValidator = v.union(
  v.object({ kind: v.literal('progress'), step: breakoutProvisioningStepValidator }),
  v.object({ kind: v.literal('running'), workingDir: v.string(), imageRef: v.string() }),
  v.object({ kind: v.literal('stopped') }),
  v.object({ kind: v.literal('failed'), code: v.string(), message: v.string() })
);

/** Daemon rows are read per room: at most this many ids per `listBreakoutRoomStates` call. */
const MAX_ROOM_STATE_IDS = 100;

/** A breakout session id: 256 random bits, base64url (the schema's documented contract). */
function newBreakoutSessionId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function breakoutError(code: BackendError['code'], message: string): ConvexError<BackendError> {
  return new ConvexError<BackendError>({ code, message });
}

async function loadLifecycleRow(ctx: MutationCtx, chatroomId: Id<'chatroom_rooms'>) {
  const row = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (!row) {
    throw breakoutError(BACKEND_ERROR_CODES.BREAKOUT_ROOM_NOT_FOUND, 'Breakout room not found.');
  }
  return row;
}

// ─── User mutations ──────────────────────────────────────────────────────────

export const createBreakoutRoom = mutation({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
    clientRequestId: v.string(),
    name: v.optional(v.string()),
    teamStructureId: v.optional(v.string()),
    machineId: v.optional(v.string()),
    /** Deploy one parent backlog item into the new room. */
    backlogItemId: v.optional(v.id('chatroom_backlog')),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    const { chatroomId } = await createBreakoutRoomUseCase(ctx, {
      userId: session.userId,
      parentChatroomId: args.parentChatroomId,
      clientRequestId: args.clientRequestId,
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.teamStructureId !== undefined ? { teamStructureId: args.teamStructureId } : {}),
      ...(args.machineId !== undefined ? { machineId: args.machineId } : {}),
      backlogItemId: args.backlogItemId,
    });
    return { chatroomId };
  },
});

/** The terminal exit: stop the container and keep the room's history readable. */
export const updateBreakoutRoomRetire = mutation({
  args: { ...SessionIdArg, chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return await retireBreakoutRoom(ctx, {
      chatroomId: args.chatroomId,
      reason: 'user',
      now: Date.now(),
      enqueueStop: true,
    });
  },
});

/** Re-provision a failed, stopped or stalled room under a new generation. Same gate as create. */
export const updateBreakoutRoomRestart = mutation({
  args: { ...SessionIdArg, chatroomId: v.id('chatroom_rooms') },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const row = await loadLifecycleRow(ctx, args.chatroomId);
    if (row.lifecycle === 'retired' || row.isActive === false) {
      throw breakoutError(
        BACKEND_ERROR_CODES.BREAKOUT_ROOM_RETIRED,
        'This breakout room is retired.'
      );
    }
    const now = Date.now();
    const stalled = isBreakoutProvisioningStalled(row, now);
    if (row.lifecycle !== 'failed' && row.lifecycle !== 'stopped' && !stalled) {
      throw breakoutError(
        BACKEND_ERROR_CODES.INVALID_STATE,
        `Only a failed, stopped or stalled breakout room can be restarted (current state: ${row.lifecycle}).`
      );
    }
    const parent = await ctx.db.get('chatroom_rooms', row.parentChatroomId);
    if (!parent || parent.status !== 'active') {
      throw breakoutError(
        BACKEND_ERROR_CODES.BREAKOUT_PARENT_ARCHIVED,
        'The parent chatroom is archived; this breakout room cannot be restarted.'
      );
    }

    const availability = await resolveBreakoutAvailability(ctx, {
      parentChatroomId: row.parentChatroomId,
      ownerId: session.userId,
    });
    // The room's clone and container live on its own machine, so it must still be the seed machine.
    assertBreakoutAvailable(availability, {
      intent: 'restart',
      requestedMachineId: row.machineId,
      selfCountedAsRunning: row.lifecycle === 'provisioning',
    });

    const generation = row.runtimeGeneration + 1;
    await ctx.db.patch('chatroom_breakoutRooms', row._id, {
      lifecycle: 'provisioning',
      runtimeGeneration: generation,
      provisioningStep: undefined,
      lifecycleError: undefined,
      isActive: true,
      lifecycleUpdatedAt: now,
    });
    await enqueueMachineCommand(ctx, {
      machineId: row.machineId,
      now,
      command: {
        type: 'daemon.breakoutEnsure',
        breakoutChatroomId: args.chatroomId,
        generation,
      },
    });
    return { status: 'provisioning' as const };
  },
});

/** Clears the parent's review indicator for this room. */
export const updateBreakoutAttentionSeen = mutation({
  args: { ...SessionIdArg, chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    await markBreakoutAttentionSeen(ctx, { chatroomId: args.chatroomId, now: Date.now() });
    return { success: true as const };
  },
});

// ─── User queries ────────────────────────────────────────────────────────────

export const listBreakoutRooms = query({
  args: { ...SessionIdArg, parentChatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    return await listBreakoutRoomRows(ctx, args.parentChatroomId);
  },
});

export const listRetiredBreakoutRooms = query({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    return await listRetiredBreakoutRoomRows(ctx, args.parentChatroomId, args.paginationOpts);
  },
});

/** Always-mounted activity-bar subscription. Fail-open: an unauthorized caller sees zero. */
export const getBreakoutAttentionCount = query({
  args: { ...SessionIdArg, parentChatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    const access = await getChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    if (!access) return { count: 0 };
    return { count: await countBreakoutAttention(ctx, args.parentChatroomId) };
  },
});

/** `shared`: a breakout agent reads its own room context from inside the room. */
export const getBreakoutRoomContext = query({
  args: { ...SessionIdArg, chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    const access = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');
    return await loadBreakoutRoomContext(ctx, access.chatroom);
  },
});

export const getBreakoutAvailability = query({
  args: { ...SessionIdArg, parentChatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.parentChatroomId);
    return await resolveBreakoutAvailability(ctx, {
      parentChatroomId: args.parentChatroomId,
      ownerId: session.userId,
    });
  },
});

// ─── Daemon functions ────────────────────────────────────────────────────────
// Each verifies machine ownership, then the room's own machineId before it answers.

export const getBreakoutRuntimeSpec = query({
  args: { ...SessionIdArg, machineId: v.string(), chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', args.chatroomId))
      .first();
    if (!row || row.machineId !== args.machineId) return null;
    const seed = await ctx.db.get('chatroom_workspaces', row.seedWorkspaceId);
    if (!seed) return null;
    return {
      chatroomId: row.chatroomId,
      parentChatroomId: row.parentChatroomId,
      lifecycle: row.lifecycle,
      generation: row.runtimeGeneration,
      containerName: row.containerName,
      seed: { workingDir: seed.workingDir, workspaceId: seed._id },
    };
  },
});

/**
 * Owner-scoped, not machine-scoped: a re-registered machine must be able to stop the containers
 * of rooms it used to host, so the rows are filtered by owner rather than by machine.
 */
export const listBreakoutRoomStates = query({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomIds: v.array(v.id('chatroom_rooms')),
  },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const states = [];
    for (const chatroomId of args.chatroomIds.slice(0, MAX_ROOM_STATE_IDS)) {
      const row = await ctx.db
        .query('chatroom_breakoutRooms')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
        .first();
      if (!row || row.ownerId !== auth.userId) continue;
      states.push({
        chatroomId,
        lifecycle: row.lifecycle,
        generation: row.runtimeGeneration,
      });
    }
    return states;
  },
});

export const createBreakoutRuntimeSession = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    generation: v.number(),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await loadLifecycleRow(ctx, args.chatroomId);
    // A machine re-authorised to another user must not drive the previous owner's room.
    if (row.ownerId !== auth.userId) {
      throw breakoutError(
        BACKEND_ERROR_CODES.ACCESS_DENIED,
        'Access denied: this breakout room belongs to another user.'
      );
    }
    if (row.machineId !== args.machineId) {
      throw breakoutError(
        BACKEND_ERROR_CODES.BREAKOUT_MACHINE_MISMATCH,
        `Breakout room agents run only on machine ${row.machineId}.`
      );
    }
    if (
      row.lifecycle === 'retired' ||
      row.isActive === false ||
      args.generation < row.runtimeGeneration
    ) {
      throw breakoutError(
        BACKEND_ERROR_CODES.BREAKOUT_ROOM_RETIRED,
        'This breakout room is retired or superseded.'
      );
    }
    const now = Date.now();
    // One live credential per room: a new container supersedes the previous one.
    await revokeBreakoutSessions(ctx, args.chatroomId, now);
    const sessionId = newBreakoutSessionId();
    await ctx.db.insert('chatroom_breakoutSessions', {
      sessionId,
      chatroomId: args.chatroomId,
      userId: auth.userId,
      machineId: args.machineId,
      createdAt: now,
    });
    return { sessionId };
  },
});

export const writeBreakoutRuntimeReport = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    generation: v.number(),
    report: breakoutRuntimeReportValidator,
  },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const result = await writeBreakoutRuntimeReportUseCase(ctx, {
      ownerId: auth.userId,
      machineId: args.machineId,
      chatroomId: args.chatroomId,
      generation: args.generation,
      report: args.report,
      now: Date.now(),
    });
    // `running` creates the room's primary workspace, so it is the first moment the room can start
    // an agent. Wake the team only when work is already waiting: that is a seeded deploy, and an
    // ordinary empty-room restart is left alone.
    if (!result.ignored && args.report.kind === 'running') {
      const pending = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .first();
      if (pending) {
        await ctx.scheduler.runAfter(0, internal.agents.startNonRunningAgentsForChatroom, {
          chatroomId: args.chatroomId,
        });
      }
    }
    return result;
  },
});

/** One stored provider credential, typed from the table so writes match the validator exactly. */
type StoredProviderCredential = Doc<'chatroom_machineBreakoutCapabilities'>['claudeCredential'];

/** One provider's slot on the capability row; the write touches only this field. */
type ProviderSlot =
  { claudeCredential: StoredProviderCredential } | { opencodeCredential: StoredProviderCredential };

/**
 * Presence-only credential report from the host CLI. A breakout session is refused before any read
 * or write: a room must never be able to lift its own create gate, exactly like
 * `machines.refreshCapabilities`.
 */
export const updateMachineBreakoutCredentialStatus = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    /** Defaults to anthropic so a CLI installed before PR 3 keeps working. */
    provider: v.optional(breakoutProviderValidator),
    configured: v.boolean(),
    kind: v.optional(breakoutCredentialKindValidator),
  },
  handler: async (ctx, args) => {
    await rejectBreakoutSession(ctx, args.sessionId);
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const now = Date.now();
    const credential: StoredProviderCredential = {
      configured: args.configured,
      ...(args.kind ? { kind: args.kind } : {}),
    };
    await writeProviderCredential(ctx, {
      machineId: args.machineId,
      slot: providerSlot(args.provider ?? 'anthropic', credential),
      now,
    });
    return { success: true as const };
  },
});

/** The one credential slot a write touches. The other provider's slot is never read or rewritten. */
function providerSlot(
  provider: BreakoutProvider,
  credential: StoredProviderCredential
): ProviderSlot {
  return provider === 'anthropic'
    ? { claudeCredential: credential }
    : { opencodeCredential: credential };
}

/** Patches the machine's capability row, or inserts it with the other slot as not configured. */
async function writeProviderCredential(
  ctx: MutationCtx,
  input: { machineId: string; slot: ProviderSlot; now: number }
): Promise<void> {
  const existing = await ctx.db
    .query('chatroom_machineBreakoutCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.machineId))
    .first();
  if (existing) {
    await ctx.db.patch('chatroom_machineBreakoutCapabilities', existing._id, {
      ...input.slot,
      updatedAt: input.now,
    });
    return;
  }
  await ctx.db.insert('chatroom_machineBreakoutCapabilities', {
    machineId: input.machineId,
    docker: { state: 'unknown' },
    claudeCredential: { configured: false },
    ...input.slot,
    checkedAt: input.now,
    updatedAt: input.now,
  });
}
