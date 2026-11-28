/**
 * Full CLI output generator for get-next-task task delivery.
 *
 * Generates the complete text output that the CLI prints when a task is received.
 * This centralizes all structural template generation in the backend,
 * making the CLI a thin client that just prints the result.
 *
 * The output includes:
 * - Task section (IDs, context, attachments, task content)
 * - Process section (step-by-step workflow)
 * - Next Steps section (handoff instructions)
 * - Reminder footer
 */

import type { ConversationMode } from '@workspace/shared/domain/conversation-mode';

import type { PrimaryDeliveryAttachments } from '../../../src/domain/entities/message-attachments.js';
import { generateNativeTaskDeliveryOutput } from '../../native/task-delivery';
import {
  appendCliTaskDeliveryFooter,
  appendCliTaskSection,
} from '../../task-delivery/cli-task-section.js';
import { appendTaskDeliveryHandoffSections } from '../../task-delivery/core.js';
import { getCliInvocation, type CommandSurface } from '../command-surface';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FullCliOutputParams {
  chatroomId: string;
  role: string;
  /** Convex URL the render targets; the real-command invocation derives its env prefix from it. */
  convexUrl: string;
  /** Surface the render targets (`main` or `breakout`). */
  commandSurface: CommandSurface;
  teamId?: string | undefined;

  /** The task being delivered */
  task: {
    _id: string;
    content: string;
  };

  /** The message associated with the task (may be null) */
  message: {
    _id: string;
    senderRole: string;
    content: string;
  } | null;

  /** Whether this role is the team entry point (planner/coordinator). Only entry points can create contexts. */
  isEntryPoint: boolean;

  /** Available handoff targets for this role (e.g. ['builder', 'planner', 'user']) */
  availableHandoffTargets: string[];

  /** When true, omit get-next-task language (native harness task injection). */
  nativeIntegration?: boolean | undefined;

  /** Attachments from the task SOURCE message (primary delivery kinds only). */
  sourceAttachments?: PrimaryDeliveryAttachments | undefined;
  /** Standing instructions for this chatroom (null = none active). */
  standingInstructions?: string | null | undefined;
  /** Explicit conversation mode snapshot for Chat-mode direct-answer behavior. */
  conversationMode?: ConversationMode | undefined;
}

// ─── Generator ────────────────────────────────────────────────────────────────

/** Resolves the real-command invocation once per render from the surface. */
function resolveCli(params: Pick<FullCliOutputParams, 'convexUrl' | 'commandSurface'>): string {
  return getCliInvocation({ surface: params.commandSurface, convexUrl: params.convexUrl });
}

function buildNativeTaskDeliveryOutput(params: FullCliOutputParams): string {
  const {
    chatroomId,
    role,
    commandSurface,
    teamId,
    task,
    message,
    availableHandoffTargets,
    isEntryPoint,
    sourceAttachments,
    standingInstructions,
    conversationMode,
  } = params;

  return generateNativeTaskDeliveryOutput({
    chatroomId,
    role,
    cli: resolveCli(params),
    commandSurface,
    teamId,
    task,
    message: message ? { _id: message._id, senderRole: message.senderRole } : null,
    availableHandoffTargets,
    isEntryPoint,
    sourceAttachments,
    standingInstructions,
    conversationMode,
  });
}

type CliSharedHandoffParams = Pick<
  FullCliOutputParams,
  | 'chatroomId'
  | 'role'
  | 'commandSurface'
  | 'teamId'
  | 'task'
  | 'message'
  | 'availableHandoffTargets'
  | 'isEntryPoint'
  | 'conversationMode'
> & { cli: string };

function appendCliSharedHandoffSections(lines: string[], params: CliSharedHandoffParams): void {
  const { message, ...rest } = params;
  appendTaskDeliveryHandoffSections(lines, {
    ...rest,
    message: message ? { _id: message._id, senderRole: message.senderRole } : null,
  });
}

/**
 * Generate the complete CLI output for task delivery.
 *
 * This is the full text printed by the CLI after "Task received!".
 * The CLI only needs to prepend a timestamp line and print this string.
 */
export function generateFullCliOutput(params: FullCliOutputParams): string {
  const {
    chatroomId,
    role,
    commandSurface,
    teamId,
    task,
    message,
    isEntryPoint,
    availableHandoffTargets,
    nativeIntegration = false,
    sourceAttachments,
    standingInstructions,
    conversationMode,
  } = params;

  if (nativeIntegration) {
    return buildNativeTaskDeliveryOutput(params);
  }

  const cli = resolveCli(params);
  const lines: string[] = [];
  appendCliTaskSection(lines, {
    chatroomId,
    role,
    cli,
    commandSurface,
    isEntryPoint,
    task,
    message: message ? { _id: message._id, senderRole: message.senderRole } : null,
    sourceAttachments,
    standingInstructions,
  });

  appendCliSharedHandoffSections(lines, {
    chatroomId,
    role,
    cli,
    commandSurface,
    teamId,
    task,
    message,
    availableHandoffTargets,
    isEntryPoint,
    conversationMode,
  });
  appendCliTaskDeliveryFooter(lines, { chatroomId, role, cli });

  return lines.join('\n');
}
