// fallow-ignore-file complexity
/**
 * Prompt records: point-in-time evidence of what an agent was sent for a delivered row.
 *
 * Read path (authorised by chatroom access only, prd R8): one message point get →
 * eligibility → the latest confirmed delivery (modern header, else legacy receipt
 * evidence) → at most three artifact point/range reads → a serialised record.
 * Nothing here composes prompt text: a captured artifact is what the producer stored.
 *
 * Write path (prd R5/R7): insert-only rows keyed for idempotency; the optional artifact
 * write runs in a bounded subtransaction so a capture failure still commits the small
 * header and never reaches an operational caller.
 */

import { isChatroomUserRole, normalizeChatroomRole } from '@workspace/shared/domain/chatroom-role';
import { getTeamPresetId } from '@workspace/shared/domain/team-presets';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { internalMutation, mutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { renderHandoffTemplate } from '../prompts/cli/handoff-templates';
import { agentHarnessValidator } from '../src/domain/entities/agent';
import {
  PROMPT_DELIVERY_ARTIFACT_LIMITS,
  PROMPT_RECORD_CAPTURE_CUTOFF_MS,
  PROMPT_RECORD_MAX_AVAILABILITY_IDS,
  deliverySnapshotRow,
  isPromptRecordEligibleRow,
  isPromptRecordKey,
  isPromptRecordRole,
  isPromptRecordTimestamp,
  promptArtifactFits,
  promptDeliveryKindValidator,
  promptRecordModeValidator,
  promptSnapshotRowValidator,
  systemPromptBodyValidator,
  systemSnapshotRow,
  templateSnapshotRow,
  type PromptDeliveryArtifact,
  type PromptDeliveryKind,
  type PromptRecordDeliveryProvenance,
  type PromptRecordResponse,
  type PromptSnapshotRow,
  type PromptSystemArtifact,
  type PromptTemplateArtifact,
  type PromptWriteOutcome,
} from '../src/domain/entities/prompt-record';

// ─── Capture era accessors (shared by both composers and the handoff write) ──

/**
 * The epoch-milliseconds cutoff before which no captured message gains prompt text.
 * A code constant (`PROMPT_RECORD_CAPTURE_CUTOFF_MS`), never deployment configuration.
 */
export function promptRecordCaptureCutoff(): number {
  return PROMPT_RECORD_CAPTURE_CUTOFF_MS;
}

/**
 * Capture is on by construction: the era cutoff is a code constant, so no environment
 * variable or deployment setting can switch it off. Kept as one named accessor so both
 * composers and the handoff write ask the same question; it survives as a fail-safe for a
 * cutoff that is missing or non-positive.
 */
export function isPromptRecordCaptureEnabled(): boolean {
  return promptRecordCaptureCutoff() > 0;
}

/** Text is captured for a message created at or after the era cutoff; earlier rows never gain text. */
export function promptRecordIncludesText(messageCreatedAt: number): boolean {
  return messageCreatedAt >= promptRecordCaptureCutoff();
}

// ─── Input guards ───────────────────────────────────────────────────────────

function assertRole(role: string): string {
  if (!isPromptRecordRole(role)) {
    throw new ConvexError({
      code: 'INVALID_ROLE',
      message: `Invalid prompt-record role: ${JSON.stringify(role.slice(0, 80))}`,
    });
  }
  return role;
}

function assertKey(value: string, field: string): void {
  if (!isPromptRecordKey(value)) {
    throw new ConvexError({
      code: 'INVALID_INPUT',
      message: `Invalid prompt-record ${field}: expected a UUID`,
    });
  }
}

function assertObservedAt(value: number): void {
  if (!isPromptRecordTimestamp(value, Date.now())) {
    throw new ConvexError({
      code: 'INVALID_INPUT',
      message:
        'Invalid prompt-record observation time: expected a finite non-negative epoch-ms value',
    });
  }
}

// ─── Reads: artifact resolution ─────────────────────────────────────────────

async function latestDeliveryHeader(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>,
  taskId: Id<'chatroom_tasks'>
): Promise<Doc<'chatroom_promptDeliveries'> | null> {
  return ctx.db
    .query('chatroom_promptDeliveries')
    .withIndex('by_chatroom_message_deliveredAt', (q) =>
      q.eq('chatroomId', chatroomId).eq('messageId', messageId)
    )
    .order('desc')
    .filter((q) => q.eq(q.field('taskId'), taskId))
    .first();
}

/**
 * Best existing-evidence confirmation for a row that predates prompt records.
 * A preflight receipt alone proves nothing: native requires a started receipt,
 * CLI requires a started receipt or a task that started at/after the receipt's
 * print. A purged task with no started receipt cannot be confirmed.
 */
async function resolveLegacyDeliveryEvidence(
  ctx: QueryCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; taskId: Id<'chatroom_tasks'> }
): Promise<PromptRecordReceipt | null> {
  const task = await ctx.db.get('chatroom_tasks', input.taskId);
  const candidates: PromptRecordReceipt[] = [];

  for (const kind of ['native_inject', 'cli_get_next_task'] as const) {
    const started = await ctx.db
      .query('chatroom_taskDeliveryReceipts')
      .withIndex('by_chatroom_task_kind_started_delivered', (q) =>
        q
          .eq('chatroomId', input.chatroomId)
          .eq('taskId', input.taskId)
          .eq('deliveryKind', kind)
          .gt('startedAt', 0)
      )
      .order('desc')
      .first();
    const candidate = started === null ? null : toPromptRecordReceipt(started);
    if (candidate !== null) candidates.push(candidate);
  }

  const assignedRole =
    task?.assignedTo === undefined ? undefined : normalizeChatroomRole(task.assignedTo);
  if (task?.startedAt !== undefined && assignedRole !== undefined) {
    const taskStartedAt = task.startedAt;
    const preflight = await ctx.db
      .query('chatroom_taskDeliveryReceipts')
      .withIndex('by_chatroom_role_task', (q) =>
        q.eq('chatroomId', input.chatroomId).eq('role', assignedRole).eq('taskId', input.taskId)
      )
      .filter((q) =>
        q.and(
          q.eq(q.field('deliveryKind'), 'cli_get_next_task'),
          q.eq(q.field('startedAt'), undefined),
          q.lte(q.field('deliveredAt'), taskStartedAt)
        )
      )
      .take(10);
    for (const receipt of preflight) {
      const candidate = toPromptRecordReceipt(receipt);
      if (candidate !== null) candidates.push(candidate);
    }
  }

  return (
    candidates.sort(
      (a, b) => b.deliveredAt - a.deliveredAt || b._creationTime - a._creationTime
    )[0] ?? null
  );
}

/** A stored receipt whose delivery kind a prompt record can describe. */
type PromptRecordReceipt = Omit<Doc<'chatroom_taskDeliveryReceipts'>, 'deliveryKind'> & {
  deliveryKind: PromptDeliveryKind;
};

/** Narrow a stored receipt to a describable kind. `enhancer_claim` rows are never evidence. */
function toPromptRecordReceipt(
  receipt: Doc<'chatroom_taskDeliveryReceipts'>
): PromptRecordReceipt | null {
  return receipt.deliveryKind === 'enhancer_claim'
    ? null
    : { ...receipt, deliveryKind: receipt.deliveryKind };
}

type ConfirmedDelivery =
  | { source: 'header'; header: Doc<'chatroom_promptDeliveries'> }
  | { source: 'legacy'; receipt: PromptRecordReceipt };

/** Prefer the modern header on a tie: it carries frozen artifact references. */
// fallow-ignore-next-line complexity
function pickConfirmedDelivery(
  header: Doc<'chatroom_promptDeliveries'> | null,
  legacy: PromptRecordReceipt | null
): ConfirmedDelivery | null {
  if (header && (!legacy || header.deliveredAt >= legacy.deliveredAt)) {
    return { source: 'header', header };
  }
  if (legacy) return { source: 'legacy', receipt: legacy };
  return null;
}

function describeDelivery(confirmed: ConfirmedDelivery): PromptRecordDeliveryProvenance {
  if (confirmed.source === 'header') {
    return {
      role: confirmed.header.role,
      harness: confirmed.header.harness ?? null,
      kind: confirmed.header.deliveryKind,
      deliveredAt: confirmed.header.deliveredAt,
    };
  }
  return {
    role: normalizeChatroomRole(confirmed.receipt.role),
    harness: null,
    kind: confirmed.receipt.deliveryKind,
    deliveredAt: confirmed.receipt.deliveredAt,
  };
}

async function readSystemArtifact(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  header: Doc<'chatroom_promptDeliveries'>
): Promise<PromptSystemArtifact> {
  const systemKey = header.systemKey;
  if (systemKey === undefined) return { kind: 'not_captured' };
  const row = await ctx.db
    .query('chatroom_promptSnapshots')
    .withIndex('by_chatroom_kind_role_key', (q) =>
      q
        .eq('chatroomId', chatroomId)
        .eq('kind', 'system')
        .eq('role', header.role)
        .eq('key', systemKey)
    )
    .first();
  if (!row) return { kind: 'not_captured' };
  if (row.body.kind === 'none') return { kind: 'no_system_prompt', capturedAt: row.capturedAt };
  if (row.body.kind === 'text') return { kind: 'not_captured' };
  return {
    kind: 'captured',
    capturedAt: row.capturedAt,
    format: row.body.kind,
    harness: row.harness ?? null,
    text: row.body.text,
  };
}

async function readDeliveryArtifact(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  header: Doc<'chatroom_promptDeliveries'>
): Promise<PromptDeliveryArtifact> {
  if (header.deliverySnapshotId === undefined) return { kind: 'not_captured' };
  const row = await ctx.db.get('chatroom_promptSnapshots', header.deliverySnapshotId);
  if (!row || row.chatroomId !== chatroomId || row.kind !== 'delivery') {
    return { kind: 'not_captured' };
  }
  if (row.body.kind !== 'text') return { kind: 'not_captured' };
  return { kind: 'captured', capturedAt: row.capturedAt, text: row.body.text };
}

async function readTemplateArtifact(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  message: Doc<'chatroom_messages'>
): Promise<PromptTemplateArtifact> {
  if (message.targetRole === undefined) return { kind: 'not_captured' };
  const targetRole = normalizeChatroomRole(message.targetRole);
  const row = await ctx.db
    .query('chatroom_promptSnapshots')
    .withIndex('by_chatroom_kind_role_key', (q) =>
      q
        .eq('chatroomId', chatroomId)
        .eq('kind', 'template')
        .eq('role', targetRole)
        .eq('key', message._id)
    )
    .first();
  if (!row) return { kind: 'not_captured' };
  const meta = {
    capturedAt: row.capturedAt,
    fromRole: row.fromRole ?? normalizeChatroomRole(message.senderRole),
    targetRole,
    mode: row.mode ?? 'code',
    teamId: row.teamId ?? null,
  };
  if (row.body.kind === 'none') return { kind: 'no_template', ...meta };
  if (row.body.kind !== 'text') return { kind: 'not_captured' };
  return { kind: 'captured', ...meta, text: row.body.text };
}

// ─── getRecord ──────────────────────────────────────────────────────────────

export const getRecord = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
  },
  handler: async (ctx, args): Promise<PromptRecordResponse> => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');

    const message = await ctx.db.get('chatroom_messages', args.messageId);
    if (!message || message.chatroomId !== args.chatroomId) return { kind: 'not_found' };

    const messageCreatedAt = message._creationTime;
    const taskId = message.taskId;
    if (!isPromptRecordEligibleRow(message) || taskId === undefined) {
      return { kind: 'not_delivered', messageCreatedAt };
    }

    const header = await latestDeliveryHeader(ctx, args.chatroomId, message._id, taskId);
    const legacy = await resolveLegacyDeliveryEvidence(ctx, {
      chatroomId: args.chatroomId,
      taskId,
    });
    const confirmed = pickConfirmedDelivery(header, legacy);
    if (!confirmed) return { kind: 'not_delivered', messageCreatedAt };

    const delivery = describeDelivery(confirmed);
    // Legacy evidence carries no text and is never reconstructed.
    if (confirmed.source === 'legacy') {
      return { kind: 'not_captured', messageCreatedAt, delivery };
    }

    const systemPrompt = await readSystemArtifact(ctx, args.chatroomId, confirmed.header);
    const deliveryPrompt = await readDeliveryArtifact(ctx, args.chatroomId, confirmed.header);
    const handoffTemplate = isChatroomUserRole(message.senderRole)
      ? ({ kind: 'not_applicable' } as const)
      : await readTemplateArtifact(ctx, args.chatroomId, message);

    // `not_applicable` is a structural fact about a user row, not captured evidence,
    // so it never promotes an otherwise empty header to a record.
    const hasEvidence =
      systemPrompt.kind !== 'not_captured' ||
      deliveryPrompt.kind !== 'not_captured' ||
      (handoffTemplate.kind !== 'not_captured' && handoffTemplate.kind !== 'not_applicable');
    if (!hasEvidence) return { kind: 'not_captured', messageCreatedAt, delivery };

    return {
      kind: 'record',
      messageCreatedAt,
      delivery,
      systemPrompt,
      deliveryPrompt,
      handoffTemplate,
    };
  },
});

// ─── listDeliveredMessageIds ────────────────────────────────────────────────

interface PromptRecordAvailability {
  messageIds: Id<'chatroom_messages'>[];
}

// fallow-ignore-next-line complexity
async function isConfirmedDelivery(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>
): Promise<boolean> {
  const message = await ctx.db.get('chatroom_messages', messageId);
  if (!message || message.chatroomId !== chatroomId) return false;
  const taskId = message.taskId;
  if (!isPromptRecordEligibleRow(message) || taskId === undefined) return false;
  if (await latestDeliveryHeader(ctx, chatroomId, message._id, taskId)) return true;
  return (await resolveLegacyDeliveryEvidence(ctx, { chatroomId, taskId })) !== null;
}

export const listDeliveredMessageIds = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    messageIds: v.array(v.id('chatroom_messages')),
  },
  handler: async (ctx, args): Promise<PromptRecordAvailability> => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');

    const unique = [...new Set(args.messageIds)];
    if (unique.length > PROMPT_RECORD_MAX_AVAILABILITY_IDS) {
      throw new ConvexError({
        code: 'INVALID_INPUT',
        message: `listDeliveredMessageIds accepts at most ${PROMPT_RECORD_MAX_AVAILABILITY_IDS} unique message ids`,
      });
    }

    const confirmed: Id<'chatroom_messages'>[] = [];
    for (const messageId of unique) {
      if (await isConfirmedDelivery(ctx, args.chatroomId, messageId)) confirmed.push(messageId);
    }
    return { messageIds: confirmed };
  },
});

// ─── writeSystemPrompt ──────────────────────────────────────────────────────

async function findArtifact(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  kind: PromptSnapshotRow['kind'],
  role: string,
  key: string
): Promise<Doc<'chatroom_promptSnapshots'> | null> {
  return ctx.db
    .query('chatroom_promptSnapshots')
    .withIndex('by_chatroom_kind_role_key', (q) =>
      q.eq('chatroomId', chatroomId).eq('kind', kind).eq('role', role).eq('key', key)
    )
    .first();
}

export const writeSystemPrompt = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    systemKey: v.string(),
    observedAt: v.number(),
    harness: v.optional(agentHarnessValidator),
    body: systemPromptBodyValidator,
  },
  handler: async (ctx, args): Promise<PromptWriteOutcome> => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');
    const role = assertRole(args.role);
    assertKey(args.systemKey, 'system key');
    assertObservedAt(args.observedAt);

    if (!isPromptRecordCaptureEnabled()) return { status: 'skipped' };

    const existing = await findArtifact(ctx, args.chatroomId, 'system', role, args.systemKey);
    if (existing) return { status: 'duplicate' };

    const row = systemSnapshotRow({
      chatroomId: args.chatroomId,
      role,
      key: args.systemKey,
      capturedAt: args.observedAt,
      ...(args.harness !== undefined ? { harness: args.harness } : {}),
      body: args.body,
    });
    if (!promptArtifactFits(row)) return { status: 'skipped' };

    try {
      await ctx.db.insert('chatroom_promptSnapshots', row);
    } catch {
      // Passive capture: an operational caller must never see a snapshot failure.
      return { status: 'skipped' };
    }
    return { status: 'stored' };
  },
});

// ─── writeDeliveredPrompt ───────────────────────────────────────────────────

export const writeDeliveredPrompt = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
    taskId: v.id('chatroom_tasks'),
    role: v.string(),
    harness: v.optional(agentHarnessValidator),
    deliveryKind: promptDeliveryKindValidator,
    attemptId: v.string(),
    observedAt: v.number(),
    systemKey: v.optional(v.string()),
    text: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<PromptWriteOutcome> => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');
    const role = assertRole(args.role);
    assertKey(args.attemptId, 'attempt id');
    if (args.systemKey !== undefined) assertKey(args.systemKey, 'system key');
    assertObservedAt(args.observedAt);

    // Idempotent by attempt: a repeat returns the existing attempt unchanged.
    const duplicate = await ctx.db
      .query('chatroom_promptDeliveries')
      .withIndex('by_chatroom_attempt', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('attemptId', args.attemptId)
      )
      .first();
    if (duplicate) return { status: 'duplicate' };

    // The writer re-verifies the frozen source links: room, row shape, both task links
    // and the concrete current assignee. A reassignment that beat this transaction
    // drops the observation instead of attaching it to the wrong role or task.
    const message = await ctx.db.get('chatroom_messages', args.messageId);
    if (!message || message.chatroomId !== args.chatroomId) return { status: 'skipped' };
    if (!isPromptRecordEligibleRow(message)) return { status: 'skipped' };
    if (message.taskId === undefined || message.taskId !== args.taskId) {
      return { status: 'skipped' };
    }
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task || task.chatroomId !== args.chatroomId) return { status: 'skipped' };
    if (task.sourceMessageId !== message._id) return { status: 'skipped' };
    if (task.assignedTo === undefined || normalizeChatroomRole(task.assignedTo) !== role) {
      return { status: 'skipped' };
    }

    // Text is capped by the message's era: a message created before the capture cutoff never
    // gains text from a redelivery, but still confirms metadata.
    let deliverySnapshotId: Id<'chatroom_promptSnapshots'> | undefined;
    if (args.text !== undefined && promptRecordIncludesText(message._creationTime)) {
      const row = deliverySnapshotRow({
        chatroomId: args.chatroomId,
        role,
        key: args.attemptId,
        capturedAt: args.observedAt,
        text: args.text,
      });
      if (promptArtifactFits(row)) {
        try {
          const inserted = await ctx.runMutation(
            internal.promptRecords.writeArtifact,
            { row },
            { transactionLimits: PROMPT_DELIVERY_ARTIFACT_LIMITS }
          );
          if (inserted !== null) deliverySnapshotId = inserted;
        } catch {
          // A snapshot-specific failure still commits the small header below (prd R7).
        }
      }
    }

    await ctx.db.insert('chatroom_promptDeliveries', {
      chatroomId: args.chatroomId,
      messageId: message._id,
      taskId: args.taskId,
      role,
      ...(args.harness !== undefined ? { harness: args.harness } : {}),
      deliveryKind: args.deliveryKind,
      attemptId: args.attemptId,
      deliveredAt: args.observedAt,
      ...(args.systemKey !== undefined ? { systemKey: args.systemKey } : {}),
      ...(deliverySnapshotId !== undefined ? { deliverySnapshotId } : {}),
    });
    return { status: 'stored' };
  },
});

// ─── Internal bounded writes ────────────────────────────────────────────────

/**
 * Insert one prepared artifact, idempotent by key. Returns the stored row's id, or
 * `null` when the document would exceed the ceiling (omitted whole — never truncated).
 */
export const writeArtifact = internalMutation({
  args: { row: promptSnapshotRowValidator },
  handler: async (ctx, args): Promise<Id<'chatroom_promptSnapshots'> | null> => {
    const existing = await findArtifact(
      ctx,
      args.row.chatroomId,
      args.row.kind,
      args.row.role,
      args.row.key
    );
    if (existing) return existing._id;
    if (!promptArtifactFits(args.row as PromptSnapshotRow)) return null;
    return ctx.db.insert('chatroom_promptSnapshots', args.row);
  },
});

/**
 * Capture the governing `sender → recipient` handoff template for one written handoff.
 *
 * Runs as the final optional operation of the handoff write inside its own bounded
 * subtransaction: the canonical renderer produces the write-time catalogue text with
 * the original pair, mode and command surface; a null render is stored as an explicit
 * no-template state. Callers catch; a failure here never touches the committed handoff.
 */
export const writeGoverningTemplate = internalMutation({
  args: {
    chatroomId: v.id('chatroom_rooms'),
    messageId: v.id('chatroom_messages'),
    fromRole: v.string(),
    targetRole: v.string(),
    teamId: v.optional(v.string()),
    mode: promptRecordModeValidator,
    nativeIntegration: v.boolean(),
    cli: v.string(),
    commandSurface: v.union(v.literal('main'), v.literal('breakout')),
  },
  handler: async (ctx, args): Promise<{ written: boolean }> => {
    if (!isPromptRecordCaptureEnabled()) return { written: false };

    const fromRole = normalizeChatroomRole(args.fromRole);
    const targetRole = normalizeChatroomRole(args.targetRole);
    const existing = await findArtifact(
      ctx,
      args.chatroomId,
      'template',
      targetRole,
      args.messageId
    );
    if (existing) return { written: false };

    const teamPresetId = args.teamId === undefined ? undefined : getTeamPresetId(args.teamId);
    const text =
      teamPresetId === undefined
        ? null
        : renderHandoffTemplate(
            { teamId: teamPresetId, fromRole, toRole: targetRole },
            {
              nativeIntegration: true,
              // A native sender disclosure carries the real room; the manual command view
              // keeps the placeholder room id, matching `chatroom handoff view-template`.
              ...(args.nativeIntegration ? { chatroomId: args.chatroomId } : {}),
              cli: args.cli,
              commandSurface: args.commandSurface,
              conversationMode: args.mode,
            }
          );

    const row = templateSnapshotRow({
      chatroomId: args.chatroomId,
      key: args.messageId,
      capturedAt: Date.now(),
      fromRole,
      targetRole,
      ...(args.teamId !== undefined ? { teamId: args.teamId.trim().toLowerCase() } : {}),
      mode: args.mode,
      text,
    });
    if (!promptArtifactFits(row)) return { written: false };

    await ctx.db.insert('chatroom_promptSnapshots', row);
    return { written: true };
  },
});
