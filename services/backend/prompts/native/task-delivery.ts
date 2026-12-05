/**
 * Slim task delivery output for native-integration harnesses.
 *
 * Focus: task content + task intake + next steps + handoff templates + handoff commands.
 * No listen-loop, injection, or session-lifecycle framing — the system
 * delivers work; the agent completes it and hands off.
 */

import {
  getNativeTaskStartedPrompt,
  getNativeTaskStartedPromptForHandoffRecipient,
} from './task-started-content';
import {
  appendTaskDeliveryHandoffSections,
  type TaskDeliveryParams,
} from '../task-delivery/core.js';
import { renderTaskEnvelopeLines } from '../task-delivery/render-task-envelope.js';

export type NativeTaskDeliveryParams = TaskDeliveryParams;

// fallow-ignore-next-line complexity
function resolveNativeTaskIntakeContent(
  params: Pick<NativeTaskDeliveryParams, 'isEntryPoint'>
): string {
  const { isEntryPoint } = params;
  if (!isEntryPoint) {
    return getNativeTaskStartedPromptForHandoffRecipient();
  }
  return getNativeTaskStartedPrompt();
}

function appendNativeTaskIntake(
  lines: string[],
  params: Pick<NativeTaskDeliveryParams, 'chatroomId' | 'role' | 'cli' | 'teamId' | 'isEntryPoint'>
): void {
  lines.push('', '<task-intake>', resolveNativeTaskIntakeContent(params), '</task-intake>');
}

function appendNativeTaskSection(
  lines: string[],
  params: Pick<
    NativeTaskDeliveryParams,
    | 'chatroomId'
    | 'role'
    | 'commandSurface'
    | 'task'
    | 'message'
    | 'isEntryPoint'
    | 'sourceAttachments'
    | 'standingInstructions'
  >
): void {
  lines.push(
    ...renderTaskEnvelopeLines({
      ...params,
      deliveryMode: 'native',
      isEntryPoint: params.isEntryPoint ?? false,
      standingInstructions: params.standingInstructions,
    })
  );
}

/** Task body, task intake, next steps, templates, and handoff commands. */
export function generateNativeTaskDeliveryOutput(params: NativeTaskDeliveryParams): string {
  const {
    chatroomId,
    role,
    cli,
    commandSurface,
    teamId,
    task,
    message,
    availableHandoffTargets,
    isEntryPoint,
    sourceAttachments,
    standingInstructions,
  } = params;

  const lines: string[] = [];
  appendNativeTaskSection(lines, {
    chatroomId,
    role,
    commandSurface,
    task,
    message,
    isEntryPoint,
    sourceAttachments,
    standingInstructions,
  });
  appendNativeTaskIntake(lines, {
    chatroomId,
    role,
    cli,
    teamId,
    isEntryPoint,
  });
  appendTaskDeliveryHandoffSections(lines, {
    chatroomId,
    role,
    cli,
    commandSurface,
    teamId,
    message,
    availableHandoffTargets,
    isEntryPoint,
  });

  return lines.join('\n').trim();
}
