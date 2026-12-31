/**
 * Shared task-delivery prompt assembly.
 *
 * Single source of truth for the standard delivery prompt consumed by every
 * delivery paths. Path-specific behaviour lives in the callers (auth and
 * harness integration); the prompt body is composed here so ephemeral agents
 * receive exactly the same delivery prompt as permanent agents.
 */

import { ConvexError } from 'convex/values';

import { withActiveTeamStructure } from './chatroomTeam';
import { buildAvailableHandoffRoles } from './handoffRoles';
import { persistedTaskRequestsNewSession } from './taskEnvelope';
import { generateFullCliOutput } from '../../prompts/cli/get-next-task/fullOutput';
import { getConfig } from '../../prompts/config/index';
import {
  assemblePrimaryDeliveryAttachments,
  resolvePrimaryDeliveryAssemblyInput,
} from '../../src/domain/entities/assemble-primary-delivery-attachments';
import { isNativeHarness } from '../../src/domain/entities/harness/types';
import type { PrimaryDeliveryAttachments } from '../../src/domain/entities/message-attachments';
import { isActiveParticipant } from '../../src/domain/entities/participant';
import type { PromptRecordDeliveryHint } from '../../src/domain/entities/prompt-record';
import { getActiveStandingInstructions } from '../../src/domain/entities/standing-instructions';
import { getTeamEntryPoint } from '../../src/domain/entities/team';
import { getLastSentLaunchRequestForRole } from '../../src/domain/usecase/agent/get-last-sent-launch-request';
import { requireAvailableBacklogChatroom } from '../../src/domain/usecase/backlog/resolve-backlog-chatroom';
import { getTeamRolesFromChatroom } from '../../src/domain/usecase/chatroom/get-team-roles';
import { resolveMessageSessionId } from '../../src/domain/usecase/conversation/resolve-session-window';
import type { TaskStatus } from '../../src/domain/usecase/task/transition-task';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

type DeliveryCtx = QueryCtx | MutationCtx;

const config = getConfig();

// =============================================================================
// Source-message attachments
// =============================================================================

interface SourceMessageAttachmentFields {
  chatroomId: Id<'chatroom_rooms'>;
  attachedSnippets?:
    { reference: string; fileSource: string; selectedContent: string }[] | undefined;
  attachedCodesketches?: { name: string; files: { path: string; content: string }[] }[] | undefined;
  attachedTaskIds?: Id<'chatroom_tasks'>[] | undefined;
  attachedBacklogItemIds?: Id<'chatroom_backlog'>[] | undefined;
  attachedMessageIds?: Id<'chatroom_messages'>[] | undefined;
}

/**
 * Fetch one attachment kind by id and project it into its assembly-map entry.
 * Missing docs are skipped — a deleted attachment never blocks delivery.
 */
async function collectAttachmentEntries<TId extends string, TDoc, TEntry>(
  ids: readonly TId[] | undefined,
  getDoc: (id: TId) => Promise<TDoc | null>,
  toEntry: (doc: TDoc) => TEntry | Promise<TEntry>
): Promise<Map<string, TEntry>> {
  const entries = new Map<string, TEntry>();
  for (const id of ids ?? []) {
    const doc = await getDoc(id);
    if (doc) {
      entries.set(id, await toEntry(doc));
    }
  }
  return entries;
}

/**
 * Resolves primary-delivery attachments for task delivery from a task source
 * message's attachment IDs only (on-demand DB lookups). Returns undefined when
 * the message is absent or carries no primary-delivery attachments.
 */
async function resolveSourceAttachmentsForDelivery(
  ctx: DeliveryCtx,
  sessionId: string,
  message: SourceMessageAttachmentFields | null
): Promise<PrimaryDeliveryAttachments | undefined> {
  if (!message) return undefined;

  const [attachedTasksMap, attachedBacklogItemsMap, attachedMessagesMap] = await Promise.all([
    collectAttachmentEntries(
      message.attachedTaskIds,
      async (id) => {
        const task = await ctx.db.get('chatroom_tasks', id);
        return task?.chatroomId === message.chatroomId ? task : null;
      },
      (t) => ({
        id: t._id,
        content: t.content,
        status: t.status as TaskStatus,
        createdBy: t.createdBy,
      })
    ),
    resolveBacklogAttachmentsForDelivery(ctx, sessionId, message),
    collectAttachmentEntries(
      message.attachedMessageIds,
      async (id) => {
        const attached = await ctx.db.get('chatroom_messages', id);
        return attached?.chatroomId === message.chatroomId ? attached : null;
      },
      async (m) => ({
        id: m._id,
        content: m.content,
        senderRole: m.senderRole,
        sessionId: await resolveMessageSessionId(ctx, m),
      })
    ),
  ]);

  // resolvePrimaryDeliveryAssemblyInput re-derives per-kind emptiness itself.
  const assemblyInput = resolvePrimaryDeliveryAssemblyInput(
    message,
    attachedBacklogItemsMap,
    attachedTasksMap,
    attachedMessagesMap
  );
  return assemblePrimaryDeliveryAttachments(assemblyInput);
}

// =============================================================================
// Delivery prompt composition
// =============================================================================

export interface BuildTaskDeliveryPromptArgs {
  sessionId: string;
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  taskId: Id<'chatroom_tasks'>;
  /** Explicit source message (CLI get-next-task); defaults to task.sourceMessageId. */
  messageId?: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'> | undefined;
  convexUrl?: string | undefined;
  /**
   * Entry-point override for delivery paths whose caller owns the entry point.
   * Defaults to the chatroom's configured team entry point.
   */
  entryPointRole?: string | undefined;
}

interface DeliveryMessage extends SourceMessageAttachmentFields {
  _id: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
  chatroomId: Id<'chatroom_rooms'>;
  _creationTime: number;
  senderRole: string;
  content: string;
}

async function getChatroomMessageOrNull(
  ctx: DeliveryCtx,
  messageId: Id<'chatroom_messages'>
): Promise<DeliveryMessage | null> {
  const message = await ctx.db.get('chatroom_messages', messageId).catch(() => null);
  return message ?? null;
}

async function getQueuedMessageOrNull(
  ctx: DeliveryCtx,
  messageId: Id<'chatroom_messageQueue'>
): Promise<DeliveryMessage | null> {
  const message = await ctx.db.get('chatroom_messageQueue', messageId).catch(() => null);
  return message ?? null;
}

/**
 * Explicit messageId (CLI get-next-task) wins; otherwise the task's source
 * message is used (native injection / job delivery). A queue id is only ever
 * reachable through an explicit id, never through the task row.
 */
async function resolveDeliverySourceMessage(
  ctx: DeliveryCtx,
  task: Doc<'chatroom_tasks'>,
  messageId: BuildTaskDeliveryPromptArgs['messageId']
): Promise<DeliveryMessage | null> {
  if (messageId) {
    const regularMessage = await getChatroomMessageOrNull(
      ctx,
      messageId as Id<'chatroom_messages'>
    );
    if (regularMessage) return regularMessage;
    return await getQueuedMessageOrNull(ctx, messageId as Id<'chatroom_messageQueue'>);
  }

  if (!task.sourceMessageId) return null;
  return await getChatroomMessageOrNull(ctx, task.sourceMessageId);
}

/**
 * The optional capture hint. Present only when the resolved source is a concrete
 * `chatroom_messages` row in this room whose links round-trip through the task:
 * a queue row, an absent row or a mismatched link yields no hint, so the producer
 * skips its observation instead of attaching evidence to the wrong row.
 */
function resolvePromptRecordHint(input: {
  task: Doc<'chatroom_tasks'>;
  message: DeliveryMessage | null;
}): PromptRecordDeliveryHint | undefined {
  const { task, message } = input;
  if (!message || task.sourceMessageId === undefined) return undefined;
  // A queue-row source can never equal a persisted task link, so this single
  // comparison rejects queue sources, absent sources and mismatched links.
  if (message._id !== task.sourceMessageId) return undefined;
  // The source id is the whole hint: capture has no epoch, so a producer always ships
  // the text it observed.
  return { messageId: task.sourceMessageId };
}

/**
 * Handoff targets for the delivery prompt. Configured team roles are
 * authoritative structural capability; active participants remain a legacy
 * fallback for empty-membership rooms.
 */
async function resolveAvailableHandoffRoles(
  ctx: DeliveryCtx,
  chatroom: Doc<'chatroom_rooms'>,
  role: string
): Promise<string[]> {
  const participants = await ctx.db
    .query('chatroom_participants')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroom._id))
    .collect();

  const waitingParticipantRoles = participants
    .filter((p) => p.role.toLowerCase() !== role.toLowerCase() && isActiveParticipant(p))
    .map((p) => p.role);

  const { teamRoles } = getTeamRolesFromChatroom(chatroom);
  return buildAvailableHandoffRoles({
    teamId: chatroom.teamId,
    teamRoles,
    currentRole: role,
    fallbackParticipantRoles: waitingParticipantRoles,
  });
}

async function resolveBacklogAttachmentsForDelivery(
  ctx: DeliveryCtx,
  sessionId: string,
  message: SourceMessageAttachmentFields
) {
  if (!message.attachedBacklogItemIds?.length) return new Map();
  const backlogChatroomId = (
    await requireAvailableBacklogChatroom(ctx, sessionId, message.chatroomId)
  ).chatroomId;
  if (!backlogChatroomId) return new Map();
  return collectAttachmentEntries(
    message.attachedBacklogItemIds,
    async (id) => {
      const item = await ctx.db.get('chatroom_backlog', id);
      return item?.chatroomId === backlogChatroomId ? item : null;
    },
    (item) => ({
      id: item._id,
      content: item.content,
      status: item.status,
    })
  );
}

/** Native integration is decided by the role's most recent agent launch. */
async function isNativeIntegrationDelivery(
  ctx: DeliveryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  role: string
): Promise<boolean> {
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, { chatroomId, role });
  return isNativeHarness(launchRequest?.agentHarness);
}

/** Entry-point status for context management. */
function resolveEntryPointStatus(
  chatroom: Doc<'chatroom_rooms'>,
  role: string,
  entryPointRoleOverride?: string | undefined
): { entryPointRole?: string; isEntryPoint: boolean } {
  const entryPointRole = entryPointRoleOverride ?? getTeamEntryPoint(chatroom);
  if (!entryPointRole) {
    // No entry point configured: deliver with entry-point context.
    return { isEntryPoint: true };
  }
  return {
    entryPointRole,
    isEntryPoint: role.toLowerCase() === entryPointRole.toLowerCase(),
  };
}

function toDeliveryMessageRef(message: DeliveryMessage | null) {
  if (!message) return null;
  return { _id: message._id, senderRole: message.senderRole, content: message.content };
}

function resolveDeliveryTeamId(chatroom: Doc<'chatroom_rooms'>) {
  return chatroom.teamId ?? 'duo';
}

/** Callers authorize `chatroomId` only; the separately supplied task id must match it. */
function requireTaskInChatroom(
  task: Doc<'chatroom_tasks'>,
  chatroomId: Id<'chatroom_rooms'>
): void {
  if (task.chatroomId !== chatroomId) {
    throw new ConvexError({
      code: 'INVALID_TASK',
      message: 'Invalid task reference: task belongs to different chatroom.',
    });
  }
}

/** The source message may come from the task link or an explicit id; both must match. */
function requireMessageInChatroom(
  message: DeliveryMessage | null,
  chatroomId: Id<'chatroom_rooms'>
): void {
  if (message && message.chatroomId !== chatroomId) {
    throw new ConvexError({
      code: 'INVALID_MESSAGE',
      message: 'Invalid message reference: message belongs to different chatroom.',
    });
  }
}

/**
 * Compose the standard task delivery prompt for one task. Callers own
 * authentication; this resolves the chatroom, task, source message,
 * participants, and task-envelope policy, then delegates to the shared
 * `generateFullCliOutput` pipeline.
 */
export async function buildTaskDeliveryPrompt(
  ctx: DeliveryCtx,
  args: BuildTaskDeliveryPromptArgs
): Promise<{ fullCliOutput: string; promptRecord?: PromptRecordDeliveryHint }> {
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task) {
    throw new Error(`Task ${args.taskId} not found`);
  }
  requireTaskInChatroom(task, args.chatroomId);

  const message = await resolveDeliverySourceMessage(ctx, task, args.messageId);
  requireMessageInChatroom(message, args.chatroomId);

  const rawChatroom = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!rawChatroom) {
    throw new Error(`Chatroom ${args.chatroomId} not found`);
  }
  const chatroom = await withActiveTeamStructure(ctx, rawChatroom);

  const availableHandoffTargets = await resolveAvailableHandoffRoles(ctx, chatroom, args.role);
  const sourceAttachments = await resolveSourceAttachmentsForDelivery(ctx, args.sessionId, message);
  const { isEntryPoint } = resolveEntryPointStatus(chatroom, args.role, args.entryPointRole);
  const nativeIntegration = await isNativeIntegrationDelivery(ctx, args.chatroomId, args.role);
  const convexUrl = config.getConvexURLWithFallback(args.convexUrl);
  const startsNewSession = persistedTaskRequestsNewSession(task);

  // Generate the complete CLI output (backend-generated, CLI just prints it)
  const fullCliOutput = generateFullCliOutput({
    chatroomId: args.chatroomId,
    role: args.role,
    convexUrl,
    teamId: resolveDeliveryTeamId(chatroom),
    task: { _id: task._id, content: task.content },
    message: toDeliveryMessageRef(message),
    isEntryPoint,
    availableHandoffTargets,
    nativeIntegration,
    sourceAttachments,
    standingInstructions: getActiveStandingInstructions(chatroom),
    startsNewSession,
  });
  const promptRecord = resolvePromptRecordHint({ task, message });
  return {
    fullCliOutput,
    ...(promptRecord !== undefined ? { promptRecord } : {}),
  };
}
