import { normalizeChatroomRole } from '@workspace/shared/domain/chatroom-role';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Doc, Id } from './_generated/dataModel';
import { mutation } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { requireSession } from './auth/session';
import {
  deliverySnapshotRow,
  systemSnapshotRow,
  templateSnapshotRow,
  type PromptSnapshotRow,
} from '../src/domain/entities/prompt-record';
import { deleteMachineProjectionRows } from '../src/domain/usecase/machine/machine-projections';

/** Fail closed unless the deployment opted into e2e seeding. */
function assertE2eSeedingEnabled(): void {
  if (process.env.E2E_SEEDING_ENABLED !== 'true') {
    throw new ConvexError({
      code: 'FORBIDDEN',
      message:
        'E2E seeding is disabled. Run: cd services/backend && npx convex env set E2E_SEEDING_ENABLED true',
    });
  }
}

/**
 * E2E-only seeding mutation — dev tooling, not a real feature.
 *
 * Deliberately outside `convex/system/` because `promoteSessionToSystemAdmin`
 * bootstraps the first system admin for e2e tests and must NOT require
 * `system_admin:access` (env-gated via E2E_SEEDING_ENABLED instead).
 * Consumer: apps/webapp/tests/e2e/support/convex-client.ts
 *
 * Promotes the user bound to the given session to `system_admin` so e2e
 * specs can exercise the admin UI. Gated by E2E_SEEDING_ENABLED (must be "true").
 * When the gate is off, the mutation throws FORBIDDEN.
 */
export const promoteSessionToSystemAdmin = mutation({
  args: { ...SessionIdArg },
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();

    const session = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', args.sessionId))
      .first();

    if (!session?.userId) {
      throw new ConvexError({ code: 'NOT_FOUND', message: 'Session has no user' });
    }

    await ctx.db.patch('users', session.userId, {
      accessLevel: 'system_admin',
      roleNames: undefined,
    });

    return { success: true as const };
  },
});

interface SeedPromptRecordArgs {
  scenario: 'record' | 'delivery_only';
  systemText?: string | undefined;
  deliveryText?: string | undefined;
  templateText?: string | undefined;
}

/**
 * Writes the artifacts the requested scenario implies. `record` writes only the
 * artifacts whose text was supplied, so a spec can shape exactly which panes are
 * captured; `delivery_only` writes none and proves the not-captured state.
 */
// fallow-ignore-next-line complexity
async function seedPromptArtifacts(
  ctx: MutationCtx,
  input: {
    chatroom: Doc<'chatroom_rooms'>;
    message: Doc<'chatroom_messages'>;
    role: string;
    attemptId: string;
    deliveredAt: number;
    args: SeedPromptRecordArgs;
  }
): Promise<{ systemKey?: string; deliverySnapshotId?: Id<'chatroom_promptSnapshots'> }> {
  if (input.args.scenario !== 'record') return {};
  const { chatroom, message, role, attemptId, deliveredAt, args } = input;
  const write = (row: PromptSnapshotRow) => ctx.db.insert('chatroom_promptSnapshots', row);

  let systemKey: string | undefined;
  if (args.systemText !== undefined) {
    systemKey = crypto.randomUUID();
    await write(
      systemSnapshotRow({
        chatroomId: chatroom._id,
        role,
        key: systemKey,
        capturedAt: deliveredAt,
        body: { kind: 'dedicated_system', text: args.systemText },
      })
    );
  }

  let deliverySnapshotId: Id<'chatroom_promptSnapshots'> | undefined;
  if (args.deliveryText !== undefined) {
    deliverySnapshotId = await write(
      deliverySnapshotRow({
        chatroomId: chatroom._id,
        role,
        key: attemptId,
        capturedAt: deliveredAt,
        text: args.deliveryText,
      })
    );
  }

  if (args.templateText !== undefined && message.targetRole !== undefined) {
    const row = templateSnapshotRow({
      chatroomId: chatroom._id,
      key: message._id,
      capturedAt: deliveredAt,
      fromRole: message.senderRole,
      targetRole: message.targetRole,
      ...(chatroom.teamId !== undefined ? { teamId: chatroom.teamId } : {}),
      mode: 'code',
      text: args.templateText,
    });
    // Capture runs on every handoff, so the handoff that created this message already stored
    // a governing template under the same key. The seed owns the fixture: replace that row
    // instead of adding a second one (a read resolves the first row stored for the key).
    const existing = await ctx.db
      .query('chatroom_promptSnapshots')
      .withIndex('by_chatroom_kind_role_key', (q) =>
        q
          .eq('chatroomId', row.chatroomId)
          .eq('kind', 'template')
          .eq('role', row.role)
          .eq('key', row.key)
      )
      .first();
    if (existing) await ctx.db.replace('chatroom_promptSnapshots', existing._id, row);
    else await write(row);
  }

  return {
    ...(systemKey !== undefined ? { systemKey } : {}),
    ...(deliverySnapshotId !== undefined ? { deliverySnapshotId } : {}),
  };
}

/**
 * Seeds one confirmed delivery (and, for `record`, its captured artifacts) for an
 * existing message so browser specs can exercise the prompt record without a CLI
 * daemon. Gated by E2E_SEEDING_ENABLED (must be "true"); throws FORBIDDEN otherwise.
 * Consumer: apps/webapp/tests/e2e/support/**
 */
export const seedPromptRecord = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
    scenario: v.union(v.literal('record'), v.literal('delivery_only')),
    systemText: v.optional(v.string()),
    deliveryText: v.optional(v.string()),
    templateText: v.optional(v.string()),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const message = await ctx.db.get('chatroom_messages', args.messageId);
    if (!message || message.chatroomId !== chatroom._id) {
      throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Message is not in this chatroom' });
    }
    const taskId = message.taskId;
    if (taskId === undefined) {
      throw new ConvexError({
        code: 'INVALID_MESSAGE',
        message: 'Seed a message that already has a task link',
      });
    }
    const task = await ctx.db.get('chatroom_tasks', taskId);
    const role = normalizeChatroomRole(task?.assignedTo ?? message.targetRole ?? 'builder');
    const attemptId = crypto.randomUUID();
    const deliveredAt = Date.now();
    const artifacts = await seedPromptArtifacts(ctx, {
      chatroom,
      message,
      role,
      attemptId,
      deliveredAt,
      args,
    });

    const deliveryId = await ctx.db.insert('chatroom_promptDeliveries', {
      chatroomId: chatroom._id,
      messageId: message._id,
      taskId,
      role,
      deliveryKind: 'cli_get_next_task',
      attemptId,
      deliveredAt,
      ...(artifacts.systemKey !== undefined ? { systemKey: artifacts.systemKey } : {}),
      ...(artifacts.deliverySnapshotId !== undefined
        ? { deliverySnapshotId: artifacts.deliverySnapshotId }
        : {}),
    });
    return { deliveryId };
  },
});

interface SeedEphemeralMachineArgs {
  machineId: string;
  hostname: string;
  fleetImage: string;
  fleetCreatedAt: number;
  online: boolean;
  lastSeenAt?: number | undefined;
}

/** Insert or patch the seeded row. A foreign owner is denied, never adopted. */
async function upsertSeededEphemeralMachine(
  ctx: MutationCtx,
  input: SeedEphemeralMachineArgs,
  userId: Id<'users'>
): Promise<void> {
  const existing = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.machineId))
    .first();
  if (existing && existing.userId !== userId) {
    throw new ConvexError({
      code: 'ACCESS_DENIED',
      message: 'This machineId belongs to another user',
    });
  }

  const fleet = {
    type: 'ephemeral' as const,
    hostname: input.hostname,
    fleetImage: input.fleetImage,
    fleetCreatedAt: input.fleetCreatedAt,
    // The transitional slice 2 projection still reads these fields. The card
    // package removes them from the projection and this seed can drop them then.
    fleetState: 'running' as const,
    fleetSyncedAt: Date.now(),
  };
  if (existing) {
    await ctx.db.patch('chatroom_machines', existing._id, fleet);
    return;
  }
  await ctx.db.insert('chatroom_machines', {
    machineId: input.machineId,
    userId,
    os: 'linux',
    registeredAt: Date.now(),
    ...fleet,
  });
}

/** Write the requested leg: online, or offline with an optional last-seen value. */
async function seedMachinePresence(
  ctx: MutationCtx,
  input: SeedEphemeralMachineArgs
): Promise<void> {
  if (input.online) {
    const now = Date.now();
    await ctx.db.insert('chatroom_machineStatus', {
      machineId: input.machineId,
      status: 'online',
      lastTransitionAt: now,
    });
    await ctx.db.insert('chatroom_machineLiveness', {
      machineId: input.machineId,
      lastSeenAt: now,
    });
    return;
  }
  if (input.lastSeenAt !== undefined) {
    await ctx.db.insert('chatroom_machineLiveness', {
      machineId: input.machineId,
      lastSeenAt: input.lastSeenAt,
    });
  }
}

/**
 * Seeds one ephemeral machine row for the Machines-card specs, so a Playwright
 * spec can exercise the card without a host fleet or a container. Gated by
 * E2E_SEEDING_ENABLED (must be "true"); throws FORBIDDEN otherwise.
 *
 * `online: true` writes a fresh status and liveness row. `online: false` removes
 * them, so the card reads offline; an optional `lastSeenAt` then gives it a
 * relative last-seen value. Consumer: the webapp package's Machines spec.
 */
export const seedEphemeralMachine = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    hostname: v.optional(v.string()),
    fleetImage: v.string(),
    fleetCreatedAt: v.number(),
    online: v.optional(v.boolean()),
    lastSeenAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertE2eSeedingEnabled();
    const auth = await requireSession(ctx, args.sessionId);
    const input: SeedEphemeralMachineArgs = {
      ...args,
      hostname: args.hostname ?? 'ephemeral-e2e',
      online: args.online ?? true,
    };

    await upsertSeededEphemeralMachine(ctx, input, auth.userId);
    // Reset the projections so the seed owns the status leg it asks for.
    await deleteMachineProjectionRows(ctx, args.machineId);
    await seedMachinePresence(ctx, input);

    return { machineId: args.machineId };
  },
});
