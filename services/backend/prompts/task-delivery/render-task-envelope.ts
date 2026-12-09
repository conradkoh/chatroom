/**
 * Shared <task> XML envelope renderer for CLI and native task delivery.
 */

import { appendStandingInstructionsSection } from './render-standing-instructions.js';
import type { PrimaryDeliveryAttachments } from '../../src/domain/entities/message-attachments.js';
import { serializeMessage } from '../../src/domain/usecase/message/serialize-message.js';
import { renderDeliveryAttachmentsBlock } from '../attachments/render-delivery-attachments.js';
import { escapeXmlAttribute, escapeXmlText } from '../attachments/xml.js';
import { getCliInvocation } from '../cli/command-surface';

export interface TaskEnvelopeParams {
  task: { _id: string; content: string };
  message: { _id: string; senderRole: string } | null;
  chatroomId: string;
  role: string;
  /** Surface the placeholder backlog examples resolve from; they never carry the env prefix. */
  isEntryPoint: boolean;
  sourceAttachments?: PrimaryDeliveryAttachments | undefined;
  deliveryMode: 'cli' | 'native';
  /** CLI-only: token activity note rendered inside <task> */
  intakeNote?: string | undefined;
  standingInstructions?: string | null | undefined;
  /** True when the task requests a fresh session. Rendered only for a user source message. */
  startsNewSession?: boolean | undefined;
}

function taskOpenTag(
  params: Pick<TaskEnvelopeParams, 'task' | 'message' | 'startsNewSession'>
): string {
  const attrs: string[] = [`task-id="${escapeXmlAttribute(params.task._id)}"`];
  if (params.message) {
    attrs.push(`origin-message-id="${escapeXmlAttribute(params.message._id)}"`);
    attrs.push(`sender="${escapeXmlAttribute(params.message.senderRole)}"`);
    if (params.message.senderRole === 'user') {
      attrs.push(`new-session="${params.startsNewSession === true ? 'true' : 'false'}"`);
    }
  }
  return `<task ${attrs.join(' ')}>`;
}

function renderOriginMessageBlock(
  message: { _id: string; senderRole: string } | null,
  content: string
): string[] {
  if (!content) return [];
  if (!message)
    return [
      '<message>',
      '<message-content>',
      escapeXmlText(content),
      '</message-content>',
      '</message>',
    ];
  return serializeMessage(
    {
      _id: message._id,
      _creationTime: 0,
      senderRole: message.senderRole,
      type: 'message',
      content,
    },
    { profile: 'task-origin' }
  ).split('\n');
}

/** Returns lines for full <task>...</task> envelope (including open/close tags). */
// fallow-ignore-next-line complexity
export function renderTaskEnvelopeLines(params: TaskEnvelopeParams): string[] {
  const lines: string[] = [taskOpenTag(params)];

  appendStandingInstructionsSection(lines, params.standingInstructions);

  lines.push(
    ...renderDeliveryAttachmentsBlock(params.sourceAttachments ?? {}, {
      chatroomId: params.chatroomId,
      role: params.role,
      cli: getCliInvocation(undefined),
      mode: params.deliveryMode,
    })
  );

  lines.push(...renderOriginMessageBlock(params.message, params.task.content));

  if (params.intakeNote) {
    lines.push('<intake-note>', escapeXmlText(params.intakeNote), '</intake-note>');
  }

  lines.push('</task>');
  return lines;
}
