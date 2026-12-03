import { normalizeChatroomRole } from '@workspace/shared/domain/chatroom-role';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Doc, Id } from './_generated/dataModel';
import { mutation } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import {
  deliverySnapshotRow,
  systemSnapshotRow,
  templateSnapshotRow,
  type PromptSnapshotRow,
} from '../src/domain/entities/prompt-record';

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
    if (process.env.E2E_SEEDING_ENABLED !== 'true') {
      throw new ConvexError({
        code: 'FORBIDDEN',
        message:
          'E2E seeding is disabled. Run: cd services/backend && npx convex env set E2E_SEEDING_ENABLED true',
      });
    }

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
    if (process.env.E2E_SEEDING_ENABLED !== 'true') {
      throw new ConvexError({
        code: 'FORBIDDEN',
        message:
          'E2E seeding is disabled. Run: cd services/backend && npx convex env set E2E_SEEDING_ENABLED true',
      });
    }
    const { chatroom } = await requireChatroomAccess(
      ctx,
      args.sessionId,
      args.chatroomId,
      'shared'
    );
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
