import { RICH_TEXT_BODY_LABELS, type RichTextBodyLabel } from './richTextBodyLabels';
import type { Message } from '../types/message';

/** Fixed, non-empty accessible name for a read-only timeline message body. */
export function getMessageBodyLabel(message: Pick<Message, 'type'>): RichTextBodyLabel {
  if (message.type === 'plan') return RICH_TEXT_BODY_LABELS.plan;
  if (message.type === 'grounding') return RICH_TEXT_BODY_LABELS.grounding;
  if (message.type === 'handoff') return RICH_TEXT_BODY_LABELS.handoff;
  return RICH_TEXT_BODY_LABELS.message;
}
