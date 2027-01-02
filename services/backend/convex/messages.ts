// fallow-ignore-file complexity code-duplication
import type { ConversationMode } from '@workspace/shared/domain/conversation-mode';
import {
  advanceTaskEnvelopeWorkflow,
  normalizeTaskEnvelope,
  withTaskEnvelopeConversationMode,
  withTaskEnvelopeSessionPolicy,
  type TaskEnvelopeV1,
} from '@workspace/shared/domain/task-envelope';
import { getHandoffSessionPolicy } from '@workspace/shared/domain/team-presets';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { composeInitPrompt } from '../prompts';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { withActiveTeamStructure } from './lib/chatroomTeam';
import { getAndIncrementQueuePosition } from './lib/chatroomUtils';
import { retireEnhancedTaskEnvelope } from './lib/enhancedModeRetirement';
import { buildTaskDeliveryPrompt } from './lib/taskDeliveryPrompt';
import {
  normalizePersistedTaskEnvelope,
  taskEnvelopeV1Validator,
  type PersistedTaskEnvelopeV1,
} from './lib/taskEnvelope';
import type { BackendErrorCode } from '../config/errorCodes';
import { getCliInvocation } from '../prompts/cli/command-surface';
import { getEnforcedHandoffTargets } from '../prompts/cli/handoff-templates';
import { getConfig } from '../prompts/config/index';
import type { AgentHarness } from '../src/domain/entities/agent';
import { normalizeChatroomType } from '../src/domain/entities/chatroom';
import { isNativeHarness } from '../src/domain/entities/harness/types';
import type { Message } from '../src/domain/entities/message';
import { isActiveParticipant } from '../src/domain/entities/participant';
import {
  PROMPT_RECORD_MIN_HEADROOM_BYTES,
  PROMPT_RECORD_MIN_HEADROOM_READS,
  PROMPT_RECORD_MIN_HEADROOM_WRITES,
  PROMPT_TEMPLATE_CAPTURE_LIMITS,
  type PromptRecordDeliveryHint,
} from '../src/domain/entities/prompt-record';
import {
  normalizeSenderAgent,
  senderAgentInputValidator,
  type SenderAgentInput,
} from '../src/domain/entities/sender-agent';
import { getTeamEntryPoint } from '../src/domain/entities/team';
import { getAgentConfig } from '../src/domain/usecase/agent/get-agent-config';
import { getLastSentLaunchRequestForRole } from '../src/domain/usecase/agent/get-last-sent-launch-request';
import { resolveRolePlacement } from '../src/domain/usecase/agent/get-role-placement';
import { validateAttachedBacklogItems } from '../src/domain/usecase/backlog/attached-backlog-items';
import {
  requireAvailableBacklogChatroom,
  requireBacklogChatroom,
} from '../src/domain/usecase/backlog/resolve-backlog-chatroom';
import { enqueueUserMessageAtFront } from '../src/domain/usecase/chatroom/enqueue-user-message-at-front';
import { getTeamRolesFromChatroom } from '../src/domain/usecase/chatroom/get-team-roles';
import { reorderQueuedMessage as reorderQueuedMessageUsecase } from '../src/domain/usecase/chatroom/reorder-queued-message';
import { sendAutomatedUserMessage } from '../src/domain/usecase/chatroom/send-automated-user-message';
import {
  markChatroomUnread,
  markPendingHandoffNotification,
} from '../src/domain/usecase/chatroom/unread-status';
import { resolveAttachedCodeSketches } from '../src/domain/usecase/codesketch/attach-codesketch';
import {
  bindHandoffAttachments,
  deleteFileAttachments,
  validateHandoffAttachments,
} from '../src/domain/usecase/file-attachment/lifecycle';
import { buildAssignedTaskViewForAction } from '../src/domain/usecase/machine/get-assigned-task-for-action';
import {
  enrichMessageAttachments,
  enrichMessages,
  filterOwnedAttachmentIds,
} from '../src/domain/usecase/message/enrich-messages';
import type { HandoffTargetDelivery } from '../src/domain/usecase/message/handoff-target-delivery';
import {
  insertChatroomMessage,
  isMessageReadModelComplete,
  linkMessageToTask,
} from '../src/domain/usecase/message/message-read-model';
import { notifyUser as notifyUserUsecase } from '../src/domain/usecase/message/notify-user';
import { walkToUserMessageId } from '../src/domain/usecase/message/resolve-origin-user-message-id';
import { listActivatedSkills } from '../src/domain/usecase/skills/list-activated-skills';
import { getChatroomQueueState } from '../src/domain/usecase/task/chatroom-queue-state';
import { createTask as createTaskUsecase } from '../src/domain/usecase/task/create-task';
import { deleteUserMessageOrTask as deleteUserMessageOrTaskUsecase } from '../src/domain/usecase/task/delete-user-message-or-task';
import { autoPromoteUnplacedRoom } from '../src/domain/usecase/task/promote-unplaced-room';
import { resolveUserMessageRef } from '../src/domain/usecase/task/resolve-user-message-task-link';
import { updateUserMessageOrTask as updateUserMessageOrTaskUsecase } from '../src/domain/usecase/task/update-user-message-or-task';

const config = getConfig();

// Types for task delivery prompt response
interface TaskDeliveryPromptResponse {
  fullCliOutput: string; // Complete CLI output for task delivery (backend-generated)
  /** Additive hint: the resolved source row a producer may confirm a delivery for. */
  promptRecord?: PromptRecordDeliveryHint;
}

// =============================================================================
// SHARED HANDLERS - Internal functions that contain the actual logic
// =============================================================================

/** Validates attached message ids against the room before a write. */
async function validateAttachedMessages(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  attachedMessageIds: Id<'chatroom_messages'>[] | undefined
): Promise<void> {
  for (const messageId of attachedMessageIds ?? []) {
    const message = await ctx.db.get('chatroom_messages', messageId);
    if (!message) {
      throw new ConvexError({
        code: 'MESSAGE_NOT_FOUND',
        message: 'One or more attached messages no longer exist. Please refresh and try again.',
      });
    }
    if (message.chatroomId !== chatroomId) {
      throw new ConvexError({
        code: 'INVALID_MESSAGE',
        message: 'Invalid message reference: message belongs to different chatroom.',
      });
    }
  }
}

/** Validates attached tasks before a message write. */
async function validateAttachedTasks(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  attachedTaskIds: Id<'chatroom_tasks'>[] | undefined
): Promise<void> {
  for (const taskId of attachedTaskIds ?? []) {
    const task = await ctx.db.get('chatroom_tasks', taskId);
    if (!task) {
      throw new ConvexError({
        code: 'TASK_NOT_FOUND',
        message: 'One or more attached tasks no longer exist. Please refresh and try again.',
      });
    }
    if (task.chatroomId !== chatroomId) {
      throw new ConvexError({
        code: 'INVALID_TASK',
        message: 'Invalid task reference: task belongs to different chatroom.',
      });
    }
    if (task.status === 'completed') {
      throw new ConvexError({
        code: 'INVALID_TASK_STATUS',
        message: 'Cannot attach completed tasks. Please select active items.',
      });
    }
  }
}

/** Internal handler for sending a message. */
async function _sendMessageHandler(
  ctx: MutationCtx,
  args: {
    sessionId: string;
    chatroomId: Id<'chatroom_rooms'>;
    senderRole: string;
    content: string;
    targetRole?: string | undefined;
    type: 'message' | 'handoff';
    attachedTaskIds?: Id<'chatroom_tasks'>[] | undefined;
    attachedBacklogItemIds?: Id<'chatroom_backlog'>[] | undefined;
    attachedMessageIds?: Id<'chatroom_messages'>[] | undefined;
    attachedSnippets?:
      { reference: string; fileSource: string; selectedContent: string }[] | undefined;
    attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[] | undefined;
    startInNewSession?: boolean | undefined;
    conversationMode?: ConversationMode | undefined;
    taskEnvelope?: TaskEnvelopeV1 | undefined;
  }
) {
  const { chatroom: authorizedChatroom, session } = await requireChatroomAccess(
    ctx,
    args.sessionId,
    args.chatroomId
  );

  const chatroom = await withActiveTeamStructure(ctx, authorizedChatroom);

  await validateAttachedTasks(ctx, args.chatroomId, args.attachedTaskIds);
  if (args.attachedBacklogItemIds?.length) {
    const { chatroomId: backlogChatroomId } = await requireBacklogChatroom(
      ctx,
      args.sessionId,
      args.chatroomId
    );
    await validateAttachedBacklogItems(ctx, backlogChatroomId, args.attachedBacklogItemIds);
  }
  await validateAttachedMessages(ctx, args.chatroomId, args.attachedMessageIds);

  // Validate attached snippets if provided
  if (args.attachedSnippets?.length) {
    if (args.attachedSnippets.length > 10) {
      throw new ConvexError({
        code: 'TOO_MANY_ATTACHMENTS',
        message: 'Cannot attach more than 10 snippets per message.',
      });
    }
    const refs = new Set<string>();
    for (const snippet of args.attachedSnippets) {
      if (!snippet.reference.startsWith('attachment-reference-')) {
        throw new ConvexError({
          code: 'INVALID_SNIPPET_REFERENCE',
          message: `Invalid snippet reference: ${snippet.reference}`,
        });
      }
      if (refs.has(snippet.reference)) {
        throw new ConvexError({
          code: 'DUPLICATE_SNIPPET_REFERENCE',
          message: `Duplicate snippet reference: ${snippet.reference}`,
        });
      }
      refs.add(snippet.reference);
    }
  }

  // Validate senderRole against the team configuration only. `senderRole` is
  // caller-claimed (like `senderAgent`) and is not bound to the session: one CLI
  // session drives every role's agent. A role outside the team is rejected
  // here; 'user' is always allowed.
  const normalizedSenderRole = args.senderRole.toLowerCase();
  if (args.attachedCodeSketchDraftIds?.length) {
    if (normalizedSenderRole !== 'user' || args.type !== 'message') {
      throw new ConvexError({
        code: 'VALIDATION_ERROR',
        message: 'codesketches can only be attached to user messages.',
        fields: ['attachedCodeSketchDraftIds'],
      });
    }
  }
  const attachedCodesketches = await resolveAttachedCodeSketches(ctx, {
    draftIds: args.attachedCodeSketchDraftIds,
    userId: session.userId,
  });
  if (normalizedSenderRole !== 'user') {
    // Check if senderRole is in teamRoles
    const { teamRoles, normalizedTeamRoles } = getTeamRolesFromChatroom(chatroom);
    if (!normalizedTeamRoles.includes(normalizedSenderRole)) {
      throw new ConvexError({
        code: 'INVALID_ROLE',
        message: `Invalid senderRole: "${args.senderRole}" is not in team configuration. Allowed roles: ${teamRoles.join(', ') || 'user'}`,
      });
    }
  }

  const isUserMessage = normalizedSenderRole === 'user' && args.type === 'message';

  // Determine target role for routing: an explicit target wins; a user message without
  // one routes to the team entry point. Declared `const` so `isHandoffToAgent` narrows it.
  const targetRole =
    args.targetRole ||
    (isUserMessage ? (getTeamEntryPoint(chatroom ?? {}) ?? undefined) : undefined);

  // Same enforced-graph contract as messages.handoff, before any write. 'user'
  // has no contract, so user messages and advisory teams are unaffected.
  if (args.type === 'handoff' && targetRole !== undefined) {
    const rejection = enforcedHandoffRejection(chatroom, args.senderRole, targetRole);
    if (rejection) throw new ConvexError(rejection);
  }

  // ─── User messages: determine status BEFORE writing ─────────────────────────
  const isHandoffToAgent =
    args.type === 'handoff' && targetRole !== undefined && targetRole.toLowerCase() !== 'user';

  if (isUserMessage) {
    const result = await sendAutomatedUserMessage(ctx, {
      chatroomId: args.chatroomId,
      content: args.content,
      ...(args.attachedTaskIds?.length ? { attachedTaskIds: args.attachedTaskIds } : {}),
      ...(args.attachedBacklogItemIds?.length
        ? { attachedBacklogItemIds: args.attachedBacklogItemIds }
        : {}),
      ...(args.attachedMessageIds?.length ? { attachedMessageIds: args.attachedMessageIds } : {}),
      ...(args.attachedSnippets?.length ? { attachedSnippets: args.attachedSnippets } : {}),
      ...(attachedCodesketches?.length ? { attachedCodesketches } : {}),
      startInNewSession: args.startInNewSession,
      userId: session.userId,
      ...(args.conversationMode !== undefined ? { conversationMode: args.conversationMode } : {}),
      ...(args.taskEnvelope !== undefined ? { taskEnvelope: args.taskEnvelope } : {}),
    });
    if (!result.ok) {
      if (result.reason === 'empty_content') {
        throw new ConvexError({
          code: 'EMPTY_CONTENT',
          message: 'Message content cannot be empty',
        });
      }
      throw new ConvexError({
        code: 'CHATROOM_NOT_ACTIVE',
        message: 'Chatroom is not active',
      });
    }
    // Wake every configured role (permanent or ephemeral) in the primary workspace.
    // The daemon remains authoritative and treats duplicate start requests as
    // idempotent.
    await ctx.scheduler.runAfter(0, internal.agents.startNonRunningAgentsForChatroom, {
      chatroomId: args.chatroomId,
    });
    return result.messageId;
  }
  // ─── Non-user messages: always write to chatroom_messages ────────────────
  const messageId = await insertChatroomMessage(ctx, {
    chatroomId: args.chatroomId,
    senderRole: args.senderRole,
    content: args.content,
    ...(targetRole !== undefined ? { targetRole } : {}),
    type: args.type,
    ...(args.attachedTaskIds?.length && { attachedTaskIds: args.attachedTaskIds }),
    ...(args.attachedBacklogItemIds?.length && {
      attachedBacklogItemIds: args.attachedBacklogItemIds,
    }),
    ...(args.attachedSnippets?.length && { attachedSnippets: args.attachedSnippets }),
  });

  await ctx.db.patch('chatroom_rooms', args.chatroomId, {
    lastActivityAt: Date.now(),
  });

  if (isHandoffToAgent) {
    const queuePosition = await getAndIncrementQueuePosition(ctx, chatroom);
    const assignedTo = targetRole;
    const { taskId } = await createTaskUsecase(ctx, {
      chatroomId: args.chatroomId,
      createdBy: args.senderRole,
      content: args.content,
      forceStatus: 'pending',
      assignedTo,
      sourceMessageId: messageId,
      attachedTaskIds: args.attachedTaskIds,
      queuePosition,
      startInNewSession: undefined,
    });
    await linkMessageToTask(ctx, messageId, taskId);

    await captureGoverningTemplate(ctx, {
      chatroomId: args.chatroomId,
      teamId: chatroom.teamId,
      messageId,
      fromRole: args.senderRole,
      targetRole: assignedTo,
      // This legacy path has no sender snapshot, so it renders the manual command view.
      senderHarness: undefined,
    });
  }

  // Update unread status for chatroom owner (skip if sender is the owner's "user" role)
  if (args.senderRole !== 'user' && chatroom.ownerId) {
    await markChatroomUnread(ctx, args.chatroomId, chatroom.ownerId, false);
  }

  return messageId;
}

const attachedSnippetArgsValidator = v.object({
  reference: v.string(),
  fileSource: v.string(),
  selectedContent: v.string(),
});

const conversationModeValidator = v.union(v.literal('chat'), v.literal('code'));

/**
 * Client-supplied envelopes may still carry the retired `code:enhanced` mode.
 * Remap and normalize at the boundary so a write never persists the literal.
 */
function toWritableTaskEnvelope(
  envelope: PersistedTaskEnvelopeV1 | undefined
): TaskEnvelopeV1 | undefined {
  if (envelope === undefined) return undefined;
  return normalizeTaskEnvelope({
    taskEnvelope: retireEnhancedTaskEnvelope(envelope) ?? envelope,
  });
}

const sendMessageMutationArgs = {
  ...SessionIdArg,
  chatroomId: v.id('chatroom_rooms'),
  senderRole: v.string(),
  content: v.string(),
  targetRole: v.optional(v.string()),
  type: v.union(v.literal('message'), v.literal('handoff')),
  attachedTaskIds: v.optional(v.array(v.id('chatroom_tasks'))),
  attachedBacklogItemIds: v.optional(v.array(v.id('chatroom_backlog'))),
  attachedMessageIds: v.optional(v.array(v.id('chatroom_messages'))),
  attachedSnippets: v.optional(v.array(attachedSnippetArgsValidator)),
  attachedCodeSketchDraftIds: v.optional(v.array(v.id('chatroom_codesketchDrafts'))),
  startInNewSession: v.optional(v.boolean()),
  conversationMode: v.optional(conversationModeValidator),
  taskEnvelope: v.optional(taskEnvelopeV1Validator),
};

export const enqueueMessageAtFront = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    content: v.string(),
    attachedTaskIds: v.optional(v.array(v.id('chatroom_tasks'))),
    attachedBacklogItemIds: v.optional(v.array(v.id('chatroom_backlog'))),
    attachedMessageIds: v.optional(v.array(v.id('chatroom_messages'))),
    attachedSnippets: v.optional(v.array(attachedSnippetArgsValidator)),
    startInNewSession: v.optional(v.boolean()),
    conversationMode: v.optional(conversationModeValidator),
    taskEnvelope: v.optional(taskEnvelopeV1Validator),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    await validateAttachedTasks(ctx, args.chatroomId, args.attachedTaskIds);
    if (args.attachedBacklogItemIds?.length) {
      const { chatroomId: backlogChatroomId } = await requireBacklogChatroom(
        ctx,
        args.sessionId,
        args.chatroomId
      );
      await validateAttachedBacklogItems(ctx, backlogChatroomId, args.attachedBacklogItemIds);
    }
    await validateAttachedMessages(ctx, args.chatroomId, args.attachedMessageIds);
    const taskEnvelope = toWritableTaskEnvelope(args.taskEnvelope);
    const result = await enqueueUserMessageAtFront(ctx, {
      chatroomId: args.chatroomId,
      content: args.content,
      userId: session.userId,
      startInNewSession: args.startInNewSession,
      ...(args.attachedTaskIds?.length ? { attachedTaskIds: args.attachedTaskIds } : {}),
      ...(args.attachedBacklogItemIds?.length
        ? { attachedBacklogItemIds: args.attachedBacklogItemIds }
        : {}),
      ...(args.attachedMessageIds?.length ? { attachedMessageIds: args.attachedMessageIds } : {}),
      ...(args.attachedSnippets?.length ? { attachedSnippets: args.attachedSnippets } : {}),
      ...(args.conversationMode !== undefined ? { conversationMode: args.conversationMode } : {}),
      ...(taskEnvelope !== undefined ? { taskEnvelope } : {}),
    });
    if (!result.ok)
      throw new ConvexError({
        code: result.reason === 'empty_content' ? 'EMPTY_CONTENT' : 'CHATROOM_NOT_ACTIVE',
        message: result.reason,
      });
    return result.messageId;
  },
});

/** Moves one queued message after `afterId` (or to the front when null). Resolves `'stale'` when either row is gone. */
export const reorderQueuedMessage = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    movedId: v.id('chatroom_messageQueue'),
    afterId: v.union(v.id('chatroom_messageQueue'), v.null()),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return reorderQueuedMessageUsecase(ctx, {
      chatroom,
      movedId: args.movedId,
      afterId: args.afterId,
    });
  },
});

/**
 * Result returned by `runHandoffHandler`.
 *
 * Every path — including early validation failures — carries the same fields so
 * callers can read the attachment and native-integration outcomes without
 * optional checks.
 */
type HandoffResult = {
  success: boolean;
  error: {
    code: BackendErrorCode;
    message: string;
    suggestedTargets?: string[];
  } | null;
  messageId: Id<'chatroom_messages'> | null;
  newTaskId: Id<'chatroom_tasks'> | null;
  /**
   * The task an unplaced (custom) room promoted. Placed rooms promote from the
   * daemon's `task_promote` request, so this stays null for them.
   */
  promotedTaskId: Id<'chatroom_tasks'> | null;
  supportsNativeIntegration: boolean;
  attachmentsDiscarded: boolean;
  targetDelivery?: HandoffTargetDelivery | undefined;
};

/**
 * Failure result for handoff rejections raised before any write. Mirrors the
 * shape of the existing validation failures so callers need no special case.
 */
function handoffFailure(
  code:
    | 'FILE_ATTACHMENT_LIMIT_EXCEEDED'
    | 'FILE_ATTACHMENT_INVALID'
    | 'FILE_ATTACHMENTS_REQUIRE_USER_TARGET',
  message: string
): HandoffResult {
  return {
    success: false,
    error: { code, message },
    messageId: null,
    newTaskId: null,
    promotedTaskId: null,
    supportsNativeIntegration: false,
    attachmentsDiscarded: false,
  };
}

/**
 * Enforced-graph check shared by every write path that creates a role-to-role
 * handoff (`messages.handoff`, `messages.sendMessage` with type 'handoff').
 * Routing contract keyed on the caller-claimed sender role, not authorization:
 * the server has no per-role identity (see trio-team-coordination decision 12).
 * Returns null when the team is advisory, the sender has no contract (incl.
 * 'user'), or the target is in the contract.
 */
function enforcedHandoffRejection(
  chatroom: Pick<Doc<'chatroom_rooms'>, 'teamId' | 'teamName'>,
  senderRole: string,
  targetRole: string
): { code: 'INVALID_TARGET_ROLE'; message: string; suggestedTargets: string[] } | null {
  const normalizedSenderRole = senderRole.toLowerCase();
  const enforcedTargets = getEnforcedHandoffTargets(chatroom.teamId, normalizedSenderRole);
  if (!enforcedTargets || enforcedTargets.includes(targetRole.toLowerCase())) return null;
  return {
    code: 'INVALID_TARGET_ROLE',
    message: `Cannot hand off from "${senderRole}" to "${targetRole}": the ${chatroom.teamName ?? chatroom.teamId} team routes coordination through its handoff contract. Allowed targets for "${normalizedSenderRole}": ${enforcedTargets.join(', ')}.`,
    suggestedTargets: [...enforcedTargets],
  };
}

/**
 * Optional governing-template capture for one written handoff (design
 * "`### Capture moments and failure containment`" items 3 and 5).
 *
 * Runs as the final optional operation, after every mandatory handoff write, in its
 * own bounded subtransaction. Capture is on by construction, so nothing can disable
 * it: only thin transaction headroom or a child failure can leave the committed
 * handoff, task and participant rows without their template artifact (prd R7).
 */
async function captureGoverningTemplate(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    teamId?: string | undefined;
    messageId: Id<'chatroom_messages'>;
    fromRole: string;
    targetRole: string;
    senderHarness: AgentHarness | undefined;
  }
): Promise<void> {
  try {
    const metrics = await ctx.meta.getTransactionMetrics();
    if (
      metrics.bytesRead.remaining < PROMPT_RECORD_MIN_HEADROOM_BYTES ||
      metrics.bytesWritten.remaining < PROMPT_RECORD_MIN_HEADROOM_BYTES ||
      metrics.documentsRead.remaining < PROMPT_RECORD_MIN_HEADROOM_READS ||
      metrics.documentsWritten.remaining < PROMPT_RECORD_MIN_HEADROOM_WRITES
    ) {
      return;
    }

    await ctx.runMutation(
      internal.promptRecords.writeGoverningTemplate,
      {
        chatroomId: input.chatroomId,
        messageId: input.messageId,
        fromRole: input.fromRole,
        targetRole: input.targetRole,
        ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
        nativeIntegration: isNativeHarness(input.senderHarness),
        cli: getCliInvocation(config.getConvexURLWithFallback(undefined)),
      },
      { transactionLimits: PROMPT_TEMPLATE_CAPTURE_LIMITS }
    );
  } catch {
    // Passive capture: a snapshot failure never fails the handoff (prd R7).
    return;
  }
}

/**
 * Refuses a handoff whose document references resolve to nothing, or to an
 * artifact another room owns.
 *
 * The invariant is room-scoped: a message may reference only the artifacts of the chatroom it is
 * written to. The CLI resolves every `--attach-document` value before it calls the gateway, so this
 * is the authoritative guard rather than the first check. Authorization, so it throws
 * rather than returning a `HandoffResult`, and it runs before any write, leaving
 * tasks, messages, attachments and usage untouched.
 *
 * Refusal order within a reference: missing row (`DOCUMENT_NOT_FOUND`) before
 * foreign row (`ACCESS_DENIED`), so an id that names nothing never reports as a
 * permission failure.
 */
async function assertAttachedArtifactsInRoom(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    artifactIds: Id<'chatroom_artifacts'>[] | undefined;
  }
): Promise<void> {
  if (!input.artifactIds || input.artifactIds.length === 0) return;

  for (const artifactId of input.artifactIds) {
    const row = await ctx.db.get('chatroom_artifacts', artifactId);
    if (row === null) {
      throw new ConvexError({
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document not found: ${artifactId}`,
      });
    }
    if (row.chatroomId !== input.chatroomId) {
      throw new ConvexError({
        code: 'ACCESS_DENIED',
        message: 'Access denied: an attached artifact belongs to another chatroom',
      });
    }
  }
}

/**
 * Builds the derived target delivery snapshot inside the committed handoff
 * transaction. Returns undefined when the target role has no placement, so the
 * caller falls back to the existing delivery queries.
 */
async function buildHandoffTargetDelivery(
  ctx: MutationCtx,
  input: {
    sessionId: string;
    chatroomId: Id<'chatroom_rooms'>;
    targetRole: string;
    taskId: Id<'chatroom_tasks'>;
    /**
     * Deployment URL of the calling daemon. `getTaskDeliveryPrompt` receives
     * the same value, so the staged prompt cannot name a different backend.
     */
    convexUrl: string | undefined;
  }
): Promise<HandoffTargetDelivery | undefined> {
  const placement = await resolveRolePlacement(ctx, {
    chatroomId: input.chatroomId,
    role: input.targetRole,
  });
  if (!placement) return undefined;
  const task = await ctx.db.get('chatroom_tasks', input.taskId);
  if (!task) return undefined;
  const taskView = buildAssignedTaskViewForAction({ task, placement });
  if (!taskView) return undefined;
  return {
    task: taskView,
    prompt: await buildTaskDeliveryPrompt(ctx, {
      sessionId: input.sessionId,
      chatroomId: input.chatroomId,
      // Use the resolved placement role so the staged prompt matches
      // getTaskDeliveryPrompt for the same role.
      role: taskView.agentConfig.role,
      taskId: input.taskId,
      convexUrl: input.convexUrl,
    }),
  };
}

/**
 * The sender role's active tasks (in_progress and acknowledged) in one room,
 * ordered by queue position. The handoff reads them to resolve the originating
 * user message and the inherited envelope; it writes no task status.
 */
async function listSenderActiveTasks(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  normalizedSenderRole: string
): Promise<Doc<'chatroom_tasks'>[]> {
  const [inProgress, acknowledged] = await Promise.all([
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', chatroomId).eq('status', 'in_progress')
      )
      .collect(),
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', chatroomId).eq('status', 'acknowledged')
      )
      .collect(),
  ]);
  return [...inProgress, ...acknowledged]
    .filter((task) => task.assignedTo?.toLowerCase() === normalizedSenderRole)
    .sort((a, b) => a.queuePosition - b.queuePosition);
}

/** @internal Shared handoff implementation for messages.handoff and legacy enqueueHandoff. */
export async function runHandoffHandler(
  ctx: MutationCtx,
  args: {
    sessionId: string;
    chatroomId: Id<'chatroom_rooms'>;
    senderRole: string;
    content: string;
    targetRole: string;
    attachedArtifactIds?: Id<'chatroom_artifacts'>[] | undefined;
    attachedFileIds?: Id<'chatroom_fileAttachments'>[] | undefined;
    // Informational sender snapshot; same caller trust as `senderRole`. Normalized
    // before storage, and a bad value never fails the handoff.
    senderAgent?: SenderAgentInput | undefined;
    // Additive fast-path request; omitted by old callers.
    includeTargetDelivery?: boolean | undefined;
    // Daemon-owned deployment URL; same caller trust as `senderRole`. Keeps the
    // staged prompt byte-identical to `getTaskDeliveryPrompt` for that daemon.
    convexUrl?: string | undefined;
    // True when the calling daemon's local task store holds active work for the
    // sender role. The terminal handoff dedup uses it instead of a task read.
    hasActiveSenderWork?: boolean | undefined;
  }
): Promise<HandoffResult> {
  // Validate session and check chatroom access (returns chatroom, throws ConvexError on auth failure)
  let chatroom;

  try {
    const result = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    chatroom = await withActiveTeamStructure(ctx, result.chatroom);
  } catch (error) {
    // Session/ownership failures keep the historical AUTH_FAILED *result* shape. Every other
    // ConvexError must reach the caller as a thrown error so the CLI can print the right hint.
    if (error instanceof ConvexError) {
      const code = (error.data as { code?: string } | undefined)?.code;
      if (code !== undefined && code !== 'AUTH_FAILED') throw error;
    }
    // Convert generic Error to structured error response
    return {
      success: false,
      error: {
        code: 'AUTH_FAILED',
        message: error instanceof Error ? error.message : 'Authentication failed',
      },
      messageId: null,
      newTaskId: null,
      promotedTaskId: null,
      supportsNativeIntegration: false,
      attachmentsDiscarded: false,
    };
  }

  // A handoff may reference only the room's own artifacts. Refused before any write.
  await assertAttachedArtifactsInRoom(ctx, {
    chatroomId: args.chatroomId,
    artifactIds: args.attachedArtifactIds,
  });

  // Validate senderRole
  const normalizedSenderRole = args.senderRole.toLowerCase();
  const normalizedTargetRole = args.targetRole.toLowerCase();
  const { teamRoles, normalizedTeamRoles } = getTeamRolesFromChatroom(chatroom);
  if (!normalizedTeamRoles.includes(normalizedSenderRole)) {
    return {
      success: false,
      error: {
        code: 'INVALID_ROLE',
        message: `Invalid senderRole: "${args.senderRole}" is not in team configuration. Allowed roles: ${teamRoles.join(', ')}`,
      },
      messageId: null,
      newTaskId: null,
      promotedTaskId: null,
      supportsNativeIntegration: false,
      attachmentsDiscarded: false,
    };
  }

  const isHandoffToUser = normalizedTargetRole === 'user';
  if (!isHandoffToUser && !normalizedTeamRoles.includes(normalizedTargetRole)) {
    return {
      success: false,
      error: {
        code: 'INVALID_TARGET_ROLE',
        message: `Cannot hand off to "${args.targetRole}": this role is not part of the current team. Available targets: ${['user', ...teamRoles].join(', ')}.`,
        suggestedTargets: ['user', ...teamRoles],
      },
      messageId: null,
      newTaskId: null,
      promotedTaskId: null,
      supportsNativeIntegration: false,
      attachmentsDiscarded: false,
    };
  }

  // Teams with an enforced handoff graph (trio) authorize only the targets their
  // role contract lists, including the `user` target. Keyed on the caller-claimed
  // senderRole — a routing contract, not access control (trio-team-coordination
  // decision 12). Enforced before any write so a rejected handoff leaves tasks,
  // messages, attachments, and usage untouched.
  const rejection = enforcedHandoffRejection(chatroom, args.senderRole, args.targetRole);
  if (rejection) {
    return {
      success: false,
      error: rejection,
      messageId: null,
      newTaskId: null,
      promotedTaskId: null,
      supportsNativeIntegration: false,
      attachmentsDiscarded: false,
    };
  }

  const now = Date.now();

  // File attachments are user-facing only. Validate them before ANY write so a
  // rejected handoff leaves tasks, messages, attachments, and usage untouched.
  let attachedFileRows: Doc<'chatroom_fileAttachments'>[] = [];
  if (args.attachedFileIds && args.attachedFileIds.length > 0) {
    if (!isHandoffToUser) {
      return handoffFailure(
        'FILE_ATTACHMENTS_REQUIRE_USER_TARGET',
        'Files can only be attached to a handoff addressed to user. Remove --attach-file or hand off to user.'
      );
    }
    const validation = await validateHandoffAttachments(ctx, {
      chatroomId: args.chatroomId,
      chatroomOwnerId: chatroom.ownerId,
      senderRole: args.senderRole,
      attachmentIds: args.attachedFileIds,
      now,
    });
    if (!validation.ok) {
      return handoffFailure(validation.code, validation.message);
    }
    attachedFileRows = validation.rows;
  }

  // The daemon owns completion: this mutation writes no task status. The
  // sender's active tasks still carry the handoff origin and envelope.
  const senderActiveTasks = await listSenderActiveTasks(ctx, args.chatroomId, normalizedSenderRole);

  // Resolve the originating user message for generic handoff lineage.
  let taskOriginMessageId: Id<'chatroom_messages'> | undefined;
  for (const task of senderActiveTasks) {
    if (!task.sourceMessageId) continue;
    const originId = await walkToUserMessageId(ctx, task.sourceMessageId);
    if (originId) {
      taskOriginMessageId = originId;
      break;
    }
  }
  // Fallback: most recent acknowledged user message in chatroom
  if (!taskOriginMessageId) {
    const recentUser = await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom_senderRole_type_createdAt', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('senderRole', 'user').eq('type', 'message')
      )
      .order('desc')
      .take(10);
    const origin = recentUser.find((m) => m.acknowledgedAt);
    if (origin) taskOriginMessageId = origin._id;
  }

  const terminalHandoffKey =
    isHandoffToUser && taskOriginMessageId
      ? `${args.chatroomId}:${taskOriginMessageId}:${normalizedSenderRole}:user`
      : undefined;

  const agentConfigResult = await getAgentConfig(ctx, {
    chatroomId: args.chatroomId,
    role: args.senderRole,
  });
  const supportsNativeIntegration =
    agentConfigResult.found && isNativeHarness(agentConfigResult.config.agentHarness);

  if (terminalHandoffKey) {
    const existing = await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom_terminalHandoffKey', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('terminalHandoffKey', terminalHandoffKey)
      )
      .order('desc')
      .first();
    const hasActiveSenderWork = args.hasActiveSenderWork ?? senderActiveTasks.length > 0;
    if (existing && !hasActiveSenderWork) {
      // Retried terminal handoff: the caller uploaded fresh files for a message
      // that already exists, so remove only those new uploads (row + blob +
      // usage). The original message's bound rows are untouched. Report the
      // discard so the CLI can warn that the files were never delivered.
      const attachmentsDiscarded = attachedFileRows.length > 0;
      if (attachmentsDiscarded) {
        await deleteFileAttachments(ctx, attachedFileRows);
      }
      return {
        success: true,
        error: null,
        messageId: existing._id,
        newTaskId: null,
        promotedTaskId: null,
        supportsNativeIntegration,
        attachmentsDiscarded,
      };
    }
  }

  // Derive the target task's inherited envelope from the exact task owned by the
  // sender role (never a recent unrelated message/task or a global chatroom mode).
  // Legacy rows (no explicit envelope) are normalized at this boundary; explicit
  // snapshots are structurally copied by normalizeTaskEnvelope and advanced once
  // through the shared pure workflow transition without mutating the source task.
  const sourceTask = senderActiveTasks[0];
  const inheritedTaskEnvelope: TaskEnvelopeV1 | undefined = sourceTask
    ? advanceTaskEnvelopeWorkflow(normalizePersistedTaskEnvelope(sourceTask))
    : undefined;

  // Per-edge session policy of the active team's handoff rules. `undefined`
  // (duo, solo, or an edge with no rule) means the target inherits the source
  // task's session policy unchanged. Applied to a fresh envelope only; the
  // source task is never mutated.
  const sessionPolicyOverride = getHandoffSessionPolicy(
    chatroom.teamId ?? '',
    normalizedSenderRole,
    normalizedTargetRole
  );
  const targetTaskEnvelope =
    inheritedTaskEnvelope && sessionPolicyOverride
      ? withTaskEnvelopeSessionPolicy(inheritedTaskEnvelope, sessionPolicyOverride)
      : inheritedTaskEnvelope;

  // TEMPORARY scalar compatibility projections for legacy readers, mirroring the
  // user-ingress recipe in send-automated-user-message.ts. The canonical envelope
  // is always inherited; the scalar projections (conversationMode /
  // startInNewSession) are only written when the source task itself carries explicit
  // policy data (explicit envelope or legacy scalars). Fully legacy-allocated chains
  // keep the projections undefined until those readers migrate to taskEnvelope.
  const legacyScalarProjections =
    sourceTask &&
    (sourceTask.taskEnvelope !== undefined ||
      sourceTask.conversationMode !== undefined ||
      sourceTask.startInNewSession !== undefined) &&
    targetTaskEnvelope
      ? {
          conversationMode: targetTaskEnvelope.conversationMode,
          startInNewSession: targetTaskEnvelope.sessionPolicy === 'new',
        }
      : undefined;

  // Completion is daemon-owned: the backend writes no task status here and
  // returns no completed ids. The daemon that owns the sender role completes
  // its active tasks locally and projects `completed` with `completedAt`.
  // Queue promotion is daemon-owned for a placed room; an unplaced (custom)
  // room runs the guarded helper after the handoff message is inserted.
  let promotedTaskId: Id<'chatroom_tasks'> | null = null;

  const handoffContent = args.content;

  // Normalize the sender snapshot at write time. Dropped values never fail the handoff.
  // Informational metadata with the same caller trust as `senderRole`; never authorization.
  const senderAgent = normalizeSenderAgent(args.senderAgent);

  // Step 2: Send the handoff message
  const messageId = await insertChatroomMessage(ctx, {
    chatroomId: args.chatroomId,
    senderRole: args.senderRole,
    content: handoffContent,
    targetRole: args.targetRole,
    type: 'handoff',
    ...(senderAgent ? { senderAgent } : {}),
    ...(args.attachedArtifactIds &&
      args.attachedArtifactIds.length > 0 && { attachedArtifactIds: args.attachedArtifactIds }),
    ...(taskOriginMessageId && { taskOriginMessageId }),
    ...(terminalHandoffKey ? { terminalHandoffKey } : {}),
    ...(attachedFileRows.length > 0 && {
      attachedFileIds: attachedFileRows.map((row) => row._id),
    }),
  });

  // Bind the validated uploads to this message in the same transaction so the
  // timeline never observes an attachedFileIds entry without its row bound.
  await bindHandoffAttachments(ctx, {
    rows: attachedFileRows,
    messageId,
    now,
  });

  // Update chatroom's lastActivityAt for sorting by recent activity
  await ctx.db.patch('chatroom_rooms', args.chatroomId, {
    lastActivityAt: now,
  });

  // Promote queued user messages only on handoff-to-user, after the handoff
  // message is inserted so conversation slice ordering stays correct (handoff
  // must precede the promoted user anchor chronologically). A placed room
  // returns `daemon_owned` and leaves promotion to its daemon.
  if (isHandoffToUser) {
    const promoteResult = await autoPromoteUnplacedRoom(ctx, args.chatroomId);
    if (promoteResult.promoted) promotedTaskId = promoteResult.promoted;
  }

  // Step 3: Create task for target agent (if not user)
  let newTaskId: Id<'chatroom_tasks'> | null = null;
  if (!isHandoffToUser) {
    // Get next queue position atomically (prevents race conditions)
    const queuePosition = await getAndIncrementQueuePosition(ctx, chatroom);

    const { taskId: createdTaskId } = await createTaskUsecase(ctx, {
      chatroomId: args.chatroomId,
      createdBy: args.senderRole,
      content: handoffContent,
      forceStatus: 'pending', // Handoffs always start as pending
      assignedTo: args.targetRole,
      sourceMessageId: messageId,
      queuePosition,
      // Inherited canonical envelope (session policy adjusted per edge) plus
      // temporary scalar compatibility projections (see legacyScalarProjections
      // above). These scalars are projections only; policy selection remains
      // driven by the canonical envelope itself.
      ...(targetTaskEnvelope ? { taskEnvelope: targetTaskEnvelope } : {}),
      ...(legacyScalarProjections
        ? legacyScalarProjections
        : {
            startInNewSession:
              sessionPolicyOverride === undefined ? undefined : sessionPolicyOverride === 'new',
          }),
    });
    newTaskId = createdTaskId;

    // Link message to task
    await linkMessageToTask(ctx, messageId, newTaskId);

    await captureGoverningTemplate(ctx, {
      chatroomId: args.chatroomId,
      teamId: chatroom.teamId,
      messageId,
      fromRole: args.senderRole,
      targetRole: args.targetRole,
      // Write-time sender snapshot first, then the sender config this handler already loaded.
      senderHarness:
        senderAgent?.harness ??
        (agentConfigResult.found ? agentConfigResult.config.agentHarness : undefined),
    });
  }

  // Step 4: Update sender's participant status to waiting.
  const participant = await ctx.db
    .query('chatroom_participants')
    .withIndex('by_chatroom_and_role', (q) =>
      q.eq('chatroomId', args.chatroomId).eq('role', args.senderRole)
    )
    .unique();

  if (participant) {
    await ctx.db.patch('chatroom_participants', participant._id, {
      lastSeenAt: Date.now(),
    });
  }

  // Step 5: Attached backlog items remain in their current status on handoff.
  // Agents should explicitly use `chatroom backlog mark-for-review` to transition
  // items they worked on to pending_user_review. Auto-transitioning all attached
  // items would incorrectly mark items that were attached for context only.

  // Update unread status for chatroom owner.
  // Handoff-to-user notification only when no tasks or queued messages remain.
  // Otherwise keep a pending marker for the completion projection to resolve.
  if (chatroom?.ownerId) {
    let shouldFlagHandoffNotification = false;
    if (isHandoffToUser) {
      const { isWorkQueueEmpty } = await getChatroomQueueState(ctx, args.chatroomId);
      shouldFlagHandoffNotification = isWorkQueueEmpty;
    }
    await markChatroomUnread(ctx, args.chatroomId, chatroom.ownerId, shouldFlagHandoffNotification);
    if (isHandoffToUser && !shouldFlagHandoffNotification) {
      await markPendingHandoffNotification(ctx, args.chatroomId, chatroom.ownerId);
    }
  }

  let targetDelivery: HandoffTargetDelivery | undefined;
  if (args.includeTargetDelivery === true && newTaskId !== null) {
    try {
      targetDelivery = await buildHandoffTargetDelivery(ctx, {
        sessionId: args.sessionId,
        chatroomId: args.chatroomId,
        targetRole: normalizedTargetRole,
        taskId: newTaskId,
        convexUrl: args.convexUrl,
      });
    } catch (error) {
      // Derived optional payload: a build failure must never fail a committed handoff.
      console.warn(
        `[handoff] target-delivery build failed task=${newTaskId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  return {
    success: true,
    error: null,
    messageId,
    newTaskId,
    promotedTaskId,
    supportsNativeIntegration,
    attachmentsDiscarded: false,
    ...(targetDelivery !== undefined ? { targetDelivery } : {}),
  };
}

/** Sends a message to a chatroom without completing the current task. */
export const sendMessage = mutation({
  args: sendMessageMutationArgs,
  handler: async (ctx, args) => {
    return _sendMessageHandler(ctx, {
      ...args,
      taskEnvelope: toWritableTaskEnvelope(args.taskEnvelope),
    });
  },
});

/** Completes the current task and sends a handoff message atomically. */
export const handoff = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    senderRole: v.string(),
    content: v.string(),
    targetRole: v.string(),
    attachedArtifactIds: v.optional(v.array(v.id('chatroom_artifacts'))),
    attachedFileIds: v.optional(v.array(v.id('chatroom_fileAttachments'))),
    senderAgent: v.optional(senderAgentInputValidator),
    includeTargetDelivery: v.optional(v.boolean()),
    convexUrl: v.optional(v.string()),
    hasActiveSenderWork: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    return runHandoffHandler(ctx, args);
  },
});

/** Sends an agent → user notice. Never completes, creates, or reassigns tasks. */
export const notifyUser = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    senderRole: v.string(),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const teamChatroom = await withActiveTeamStructure(ctx, chatroom);
    return notifyUserUsecase(ctx, {
      chatroom: teamChatroom,
      senderRole: args.senderRole,
      content: args.content,
    });
  },
});

/** Returns the allowed handoff roles for a given role based on the current message classification. */
export const getAllowedHandoffRoles = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Get active participants (exclude exited agents)
    const participants = await ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect();

    const waitingParticipants = participants.filter(
      (p) => p.role.toLowerCase() !== args.role.toLowerCase() && isActiveParticipant(p)
    );

    const availableRoles = waitingParticipants.map((p) => p.role);

    return {
      availableRoles,
    };
  },
});

const userMessageOrTaskIdArgs = {
  type: v.union(v.literal('task'), v.literal('message')),
  taskId: v.optional(v.id('chatroom_tasks')),
  messageId: v.optional(v.union(v.id('chatroom_messages'), v.id('chatroom_messageQueue'))),
};

type UserMessageOrTaskMutationArgs = {
  sessionId: string;
  type: 'task' | 'message';
  taskId?: Id<'chatroom_tasks'> | undefined;
  messageId?: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'> | undefined;
};

async function authorizeTaskTarget(
  ctx: MutationCtx,
  sessionId: string,
  taskId: Id<'chatroom_tasks'> | undefined,
  requireTargetExists: boolean
): Promise<{ type: 'task'; taskId: Id<'chatroom_tasks'> }> {
  if (!taskId) {
    throw new ConvexError({
      code: 'INVALID_TASK',
      message: 'taskId is required when type is task.',
    });
  }

  const task = await ctx.db.get('chatroom_tasks', taskId);
  if (!task) {
    if (requireTargetExists) {
      throw new ConvexError({
        code: 'TASK_NOT_FOUND',
        message: 'Task not found.',
      });
    }
    return { type: 'task', taskId };
  }

  await requireChatroomAccess(ctx, sessionId, task.chatroomId);
  return { type: 'task', taskId };
}

async function authorizeMessageTarget(
  ctx: MutationCtx,
  sessionId: string,
  messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'> | undefined,
  requireTargetExists: boolean
): Promise<{
  type: 'message';
  messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
}> {
  if (!messageId) {
    throw new ConvexError({
      code: 'INVALID_MESSAGE',
      message: 'messageId is required when type is message.',
    });
  }

  const resolved = await resolveUserMessageRef(ctx, messageId);
  if (!resolved) {
    if (requireTargetExists) {
      throw new ConvexError({
        code: 'MESSAGE_NOT_FOUND',
        message: 'Message not found.',
      });
    }
    return { type: 'message', messageId };
  }

  await requireChatroomAccess(ctx, sessionId, resolved.record.chatroomId);
  return { type: 'message', messageId };
}

async function authorizeUserMessageOrTaskAccess(
  ctx: MutationCtx,
  args: UserMessageOrTaskMutationArgs,
  options: { requireTargetExists: boolean }
): Promise<
  | { type: 'task'; taskId: Id<'chatroom_tasks'> }
  | {
      type: 'message';
      messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
    }
> {
  if (args.type === 'task') {
    return authorizeTaskTarget(ctx, args.sessionId, args.taskId, options.requireTargetExists);
  }
  return authorizeMessageTarget(ctx, args.sessionId, args.messageId, options.requireTargetExists);
}

/** Deletes a user message and/or its linked task (any lifecycle stage). */
export const deleteUserMessageOrTask = mutation({
  args: {
    ...SessionIdArg,
    ...userMessageOrTaskIdArgs,
  },
  handler: async (ctx, args) => {
    const target = await authorizeUserMessageOrTaskAccess(ctx, args, {
      requireTargetExists: false,
    });
    return deleteUserMessageOrTaskUsecase(ctx, target);
  },
});

/** Updates a user message and/or its linked task content (any lifecycle stage). */
export const updateUserMessageOrTask = mutation({
  args: {
    ...SessionIdArg,
    ...userMessageOrTaskIdArgs,
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const target = await authorizeUserMessageOrTaskAccess(ctx, args, {
      requireTargetExists: true,
    });
    return updateUserMessageOrTaskUsecase(ctx, { ...target, content: args.content });
  },
});

/** Returns queued messages (from chatroom_messageQueue) for a chatroom. */
export const listQueued = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Queue rows belong to the addressed chatroom. Backlog access is checked only
    // when an attachment reference needs enrichment.
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Enforce maximum limit to prevent unbounded queries
    const MAX_LIMIT = 1000;
    const limit = args.limit ? Math.min(args.limit, MAX_LIMIT) : MAX_LIMIT;

    const queuedMessages = await ctx.db
      .query('chatroom_messageQueue')
      .withIndex('by_chatroom_queue', (q) => q.eq('chatroomId', args.chatroomId))
      .order('asc') // Ascending by queuePosition (oldest first)
      .take(limit);

    // Transform queue records to match message shape + add isQueued flag
    const transformedMessages = queuedMessages.map((qMsg) => {
      // Normalized canonical snapshot: complete for both legacy rows (derived)
      // and rows that already persist an explicit envelope.
      const taskEnvelope = normalizePersistedTaskEnvelope(qMsg);
      return {
        _id: qMsg._id,
        _creationTime: qMsg._creationTime,
        chatroomId: qMsg.chatroomId,
        senderRole: qMsg.senderRole,
        targetRole: qMsg.targetRole,
        content: qMsg.content,
        type: qMsg.type,
        taskId: undefined as undefined, // No task until promoted
        attachedTaskIds: qMsg.attachedTaskIds,
        attachedBacklogItemIds: qMsg.attachedBacklogItemIds,
        attachedArtifactIds: qMsg.attachedArtifactIds,
        attachedMessageIds: qMsg.attachedMessageIds,
        attachedSnippets: qMsg.attachedSnippets,
        // Add queue-specific flags
        isQueued: true as const,
        queuePosition: qMsg.queuePosition,
        conversationMode: qMsg.conversationMode,
        // Derived from the envelope so the wire field has one meaning: the
        // legacy queue scalar can be absent while the envelope requests `new`.
        startInNewSession: taskEnvelope.sessionPolicy === 'new',
        taskEnvelope,
      };
    });

    // Enrich queued messages with attachment details (shared helper)
    const backlogChatroomId = transformedMessages.some(
      (message) => message.attachedBacklogItemIds?.length
    )
      ? (await requireAvailableBacklogChatroom(ctx, args.sessionId, args.chatroomId)).chatroomId
      : undefined;
    const enrichedMessages = await Promise.all(
      transformedMessages.map(async (qMsg) => {
        const [attachments, attachedTaskIds, attachedBacklogItemIds, attachedMessageIds] =
          await Promise.all([
            enrichMessageAttachments(ctx, qMsg, backlogChatroomId),
            filterOwnedAttachmentIds(ctx, 'chatroom_tasks', args.chatroomId, qMsg.attachedTaskIds),
            filterOwnedAttachmentIds(
              ctx,
              'chatroom_backlog',
              qMsg.chatroomId,
              qMsg.attachedBacklogItemIds,
              backlogChatroomId
            ),
            filterOwnedAttachmentIds(
              ctx,
              'chatroom_messages',
              args.chatroomId,
              qMsg.attachedMessageIds
            ),
          ]);
        return {
          ...qMsg,
          attachedTaskIds,
          attachedBacklogItemIds,
          attachedMessageIds,
          ...attachments,
        };
      })
    );

    return enrichedMessages.slice(-limit);
  },
});

/**
 * TEMPORARY compatibility projection for legacy scalar readers. The canonical
 * TaskEnvelopeV1 is the only policy source; these scalar columns are derived
 * from it and are NOT independent inputs. Remove together with the
 * conversationMode/startInNewSession columns after all readers migrate to
 * taskEnvelope.
 */
function taskEnvelopeLegacyProjection(envelope: TaskEnvelopeV1) {
  return {
    taskEnvelope: envelope,
    conversationMode: envelope.conversationMode,
    startInNewSession: envelope.sessionPolicy === 'new',
  };
}

/** Atomically replaces a queue row's complete TaskEnvelopeV1 in one patch. */
export const updateQueuedMessageEnvelope = mutation({
  args: {
    ...SessionIdArg,
    queuedMessageId: v.id('chatroom_messageQueue'),
    taskEnvelope: taskEnvelopeV1Validator,
  },
  handler: async (ctx, args) => {
    const record = await ctx.db.get('chatroom_messageQueue', args.queuedMessageId);
    if (!record) {
      throw new ConvexError({
        code: 'QUEUED_MESSAGE_NOT_FOUND',
        message: 'Queued message not found',
      });
    }
    await requireChatroomAccess(ctx, args.sessionId, record.chatroomId);
    // The Convex validator already rejects malformed shapes; the shared guard
    // additionally enforces the mode/preset invariant. A semantic mismatch is
    // surfaced as a clear error rather than silently normalized.
    let envelope: TaskEnvelopeV1;
    try {
      envelope = normalizeTaskEnvelope({ taskEnvelope: args.taskEnvelope });
    } catch {
      throw new ConvexError({
        code: 'INVALID_TASK_ENVELOPE',
        message: 'Invalid TaskEnvelopeV1 value',
      });
    }
    await ctx.db.patch(
      'chatroom_messageQueue',
      args.queuedMessageId,
      taskEnvelopeLegacyProjection(envelope)
    );
  },
});

/** Legacy adapter: rewrites the envelope for the requested conversation mode. */
export const updateQueuedMessageConversationMode = mutation({
  args: {
    ...SessionIdArg,
    queuedMessageId: v.id('chatroom_messageQueue'),
    conversationMode: conversationModeValidator,
  },
  handler: async (ctx, args) => {
    const record = await ctx.db.get('chatroom_messageQueue', args.queuedMessageId);
    if (!record) {
      throw new ConvexError({
        code: 'QUEUED_MESSAGE_NOT_FOUND',
        message: 'Queued message not found',
      });
    }
    await requireChatroomAccess(ctx, args.sessionId, record.chatroomId);
    const current = normalizePersistedTaskEnvelope(record);
    const next = withTaskEnvelopeConversationMode(current, args.conversationMode);
    await ctx.db.patch(
      'chatroom_messageQueue',
      args.queuedMessageId,
      taskEnvelopeLegacyProjection(next)
    );
  },
});

/** Claims a broadcast message for a specific role to prevent duplicate processing. */
export const claimMessage = mutation({
  args: {
    ...SessionIdArg,
    messageId: v.id('chatroom_messages'),
    role: v.string(),
  },
  handler: async (ctx, args) => {
    const message = await ctx.db.get('chatroom_messages', args.messageId);

    if (!message) {
      return false;
    }

    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, message.chatroomId);

    // Already claimed by someone else
    if (message.claimedByRole && message.claimedByRole !== args.role) {
      return false;
    }

    // Claim the message and set acknowledgedAt (if not already set)
    const updates: { claimedByRole: string; acknowledgedAt?: number | undefined } = {
      claimedByRole: args.role,
    };
    if (!message.acknowledgedAt) {
      updates.acknowledgedAt = Date.now();
    }
    await ctx.db.patch('chatroom_messages', args.messageId, updates);
    return true;
  },
});

/** Returns the full initialization prompt for an agent joining a chatroom. */
export const getInitPrompt = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    convexUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { chatroom: authorizedChatroom } = await requireChatroomAccess(
      ctx,
      args.sessionId,
      args.chatroomId
    );
    const chatroom = await withActiveTeamStructure(ctx, authorizedChatroom);

    // The latest submitted request is the only webapp-owned launch snapshot.
    const existingAgentRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
    });

    const activatedSkills = await listActivatedSkills(ctx, args.chatroomId, args.role);
    const promptInput = {
      chatroomId: args.chatroomId,
      role: args.role,
      teamId: chatroom.teamId,
      teamName: chatroom.teamName || 'Team',
      teamRoles: chatroom.teamRoles || [],
      teamEntryPoint: chatroom.teamEntryPoint,
      convexUrl: config.getConvexURLWithFallback(args.convexUrl),
      agentType: (existingAgentRequest?.agentType ?? 'unset') as 'remote' | 'custom' | 'unset',
      agentHarness: existingAgentRequest?.agentHarness,
      chatroomType: normalizeChatroomType(authorizedChatroom.type),
      activatedSkills,
    };

    // Compose init prompt (system prompt + init message + combined)
    const composed = composeInitPrompt(promptInput);

    // Resolve agent config to determine system prompt control
    const agentConfigResult = await getAgentConfig(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
    });
    const hasSystemPromptControl =
      agentConfigResult.found && agentConfigResult.config.hasSystemPromptControl;

    return {
      /** Combined prompt for manual mode (harnesses without system prompt support) */
      prompt: composed.initPrompt,
      /** System prompt: general instructions + role identity (for machine mode) */
      rolePrompt: composed.systemPrompt,
      /** Init message: context-gaining and next steps (first user message in machine mode) */
      initialMessage: composed.initMessage,
      /** Whether the agent has system prompt control (remote agents). If true, init prompt can be skipped. */
      hasSystemPromptControl,
      // Additive: this backend implements prompt capture, so a producer observes the init
      // text. A CLI talking to a pre-feature backend sees no hint and makes no capture RPC.
      promptSnapshotsEnabled: true as const,
    };
  },
});

/** Returns the complete task delivery prompt for an agent receiving a task. */
export const getTaskDeliveryPrompt = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    taskId: v.id('chatroom_tasks'),
    messageId: v.optional(v.union(v.id('chatroom_messages'), v.id('chatroom_messageQueue'))),
    convexUrl: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<TaskDeliveryPromptResponse> => {
    // Validate session and check chatroom access
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    return buildTaskDeliveryPrompt(ctx, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      messageId: args.messageId,
      convexUrl: args.convexUrl,
    });
  },
});

/** Returns enriched conversation history, context window, and pending task count for a role. */
export const getContextForRole = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access
    const { chatroom: authorizedChatroom } = await requireChatroomAccess(
      ctx,
      args.sessionId,
      args.chatroomId
    );
    const chatroom = await withActiveTeamStructure(ctx, authorizedChatroom);

    // Fetch the current pinned context (if any) from chatroom_contexts
    let currentContext: {
      content: string;
      createdBy: string;
      createdAt: number;
    } | null = null;

    // If the pinned context has a triggerMessageId, use it as the origin anchor
    let originMessageId: string | null = null;

    if (chatroom.currentContextId) {
      const contextDoc = await ctx.db.get('chatroom_contexts', chatroom.currentContextId);
      if (contextDoc) {
        currentContext = {
          content: contextDoc.content,
          createdBy: contextDoc.createdBy,
          createdAt: contextDoc.createdAt,
        };
        // NEW: use triggerMessageId as origin anchor if available
        if (contextDoc.triggerMessageId) {
          originMessageId = contextDoc.triggerMessageId.toString();
        }
      }
    }

    const complete = await isMessageReadModelComplete(ctx, args.chatroomId);
    const headerRows = complete
      ? await ctx.db
          .query('chatroom_messageReadModels')
          .withIndex('by_chatroom_createdAt', (q) => q.eq('chatroomId', args.chatroomId))
          .order('desc')
          .take(200)
      : [];
    // Small legacy/test rooms may contain direct inserts predating dual-write;
    // retain the broad path until a full 200-row window proves header coverage.
    const contextWindow =
      complete && headerRows.length >= 200
        ? await (async () => {
            const headers = headerRows;
            const docs: Doc<'chatroom_messages'>[] = [];
            for (const header of headers) {
              const message = await ctx.db.get('chatroom_messages', header.messageId);
              if (message) docs.push(message);
            }
            if (docs.length < headers.length) {
              return ctx.db
                .query('chatroom_messages')
                .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
                .order('desc')
                .take(200);
            }
            return docs;
          })()
        : await ctx.db
            .query('chatroom_messages')
            .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
            .order('desc')
            .take(200);

    const messages = contextWindow.reverse();

    // Find origin message
    // If triggerMessageId is set from the pinned context, use it directly;
    // otherwise fall back to the heuristic (latest acknowledged user message)
    let originMessage: (typeof messages)[0] | null = null;
    let originIndex = -1;

    if (originMessageId) {
      // Use triggerMessageId as the anchor directly
      originIndex = messages.findIndex((m) => m._id.toString() === originMessageId);
      originMessage = originIndex >= 0 ? messages[originIndex] : null;
    } else {
      // Heuristic: find the latest acknowledged user message
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (
          msg.senderRole.toLowerCase() === 'user' &&
          msg.type === 'message' &&
          msg.acknowledgedAt !== undefined
        ) {
          originMessage = msg;
          originIndex = i;
          break;
        }
      }
    }

    // Get messages from origin forward
    const contextMessages = originIndex >= 0 ? messages.slice(originIndex) : messages;

    // Agents discover pending/acknowledged tasks only through get-next-task, so the
    // filter runs first; the surviving slice is then enriched in ONE call so the
    // document-body budget spans the whole context window, not one message at a time.
    const visible: { message: Doc<'chatroom_messages'>; task: Doc<'chatroom_tasks'> | null }[] = [];
    for (const message of contextMessages) {
      const task = message.taskId ? await ctx.db.get('chatroom_tasks', message.taskId) : null;
      if (task && (task.status === 'pending' || task.status === 'acknowledged')) continue;
      visible.push({ message, task });
    }

    const hasBacklogReferences = visible.some(
      ({ message }) => message.attachedBacklogItemIds?.length
    );
    const backlogChatroomId = hasBacklogReferences
      ? (await requireAvailableBacklogChatroom(ctx, args.sessionId, args.chatroomId)).chatroomId
      : undefined;
    const enrichedMessages = await enrichMessages(
      ctx,
      visible.map((entry) => entry.message),
      { documents: true, backlogChatroomId }
    );

    const filteredMessages: Message[] = enrichedMessages.map((wireMessage, index) => {
      const task = visible[index]?.task;
      return task
        ? {
            ...wireMessage,
            task: { _id: task._id.toString(), status: task.status, content: task.content },
          }
        : wireMessage;
    });

    // Count pending tasks for this role
    const pendingTasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status_assignedTo', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'pending').eq('assignedTo', args.role)
      )
      .collect();

    return {
      messages: filteredMessages,
      currentContext,
      originMessage: originMessage
        ? {
            _id: originMessage._id.toString(),
            _creationTime: originMessage._creationTime,
            senderRole: originMessage.senderRole,
            content: originMessage.content,
            type: originMessage.type,
            taskId: originMessage.taskId?.toString(),
          }
        : null,
      pendingTasksForRole: pendingTasks.length,
    };
  },
});
