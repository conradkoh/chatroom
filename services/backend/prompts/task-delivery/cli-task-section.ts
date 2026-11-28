/**
 * CLI-specific task section for get-next-task delivery.
 */

import { renderTaskEnvelopeLines } from './render-task-envelope.js';
import type { PrimaryDeliveryAttachments } from '../../src/domain/entities/message-attachments.js';
import { getTokenActivityInProgressNote } from '../base/shared/token-activity-note';
import type { CommandSurface } from '../cli/command-surface';
import { getCompactionRecoveryOneLiner, getNextTaskReminder } from '../cli/get-next-task/reminder';

const SEP_EQUAL = '='.repeat(60);

export interface CliTaskSectionParams {
  chatroomId: string;
  role: string;
  /** Resolved invocation for real commands; may carry the local Convex env prefix. */
  cli: string;
  commandSurface: CommandSurface;
  isEntryPoint: boolean;
  task: { _id: string; content: string };
  message: { _id: string; senderRole: string } | null;
  sourceAttachments?: PrimaryDeliveryAttachments | undefined;
  standingInstructions?: string | null | undefined;
}

export function appendCliTaskSection(lines: string[], params: CliTaskSectionParams): void {
  lines.push(
    ...renderTaskEnvelopeLines({
      ...params,
      deliveryMode: 'cli',
      intakeNote: getTokenActivityInProgressNote(),
      standingInstructions: params.standingInstructions,
    })
  );
}

export function appendCliTaskDeliveryFooter(
  lines: string[],
  params: Pick<CliTaskSectionParams, 'chatroomId' | 'role' | 'cli'>
): void {
  const { chatroomId, role, cli } = params;
  lines.push('', SEP_EQUAL, getNextTaskReminder());
  lines.push(getCompactionRecoveryOneLiner({ cli, chatroomId, role }), SEP_EQUAL);
}
