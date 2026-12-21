import type { Message } from '../types/message';

/** Fixed, non-empty accessible name for a read-only timeline message body. */
export function getMessageBodyLabel(message: Pick<Message, 'type'>): string {
  if (message.type === 'plan') return 'Plan content';
  if (message.type === 'grounding') return 'Grounding content';
  if (message.type === 'handoff') return 'Handoff content';
  return 'Message content';
}
