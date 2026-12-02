// fallow-ignore-file unused-file
// Wired into the timeline in the following commits.
import type { Message } from '../../../types/message';

/**
 * Shape gate only: a row the prompt-record affordance could ever apply to.
 * Delivery is confirmed separately by `listDeliveredMessageIds`; this predicate
 * never decides that a record exists.
 *
 * Eligible: agent-target `handoff` / `plan` / `grounding` rows, and `user` `message`
 * rows that created a task. Never `progress`, `notice`, `document`, `new-context`, a
 * `user`-target handoff, or a row without a task link.
 */
// fallow-ignore-next-line complexity
export function isPromptRecordCandidate(
  message: Pick<Message, 'type' | 'senderRole' | 'targetRole' | 'taskId'>
): boolean {
  const target = message.targetRole?.toLowerCase();
  if (target === 'user') return false;
  if (message.type === 'message') {
    return message.senderRole.toLowerCase() === 'user' && Boolean(message.taskId);
  }
  return (
    (message.type === 'handoff' || message.type === 'plan' || message.type === 'grounding') &&
    Boolean(target)
  );
}
