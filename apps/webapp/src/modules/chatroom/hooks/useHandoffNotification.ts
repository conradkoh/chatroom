'use client';

// The de-scoped hook stays exported for the handoff delivery regression test;
// ConversationPanel no longer mounts it.
// fallow-ignore-file unused-file

import type { HandoffNotificationContentInput } from './handoffNotificationContent';

/** Minimal message shape the de-scoped hook accepts for its original signature. */
interface NotifiableMessage {
  _id: string;
  type: string;
  senderRole: string;
  targetRole?: string;
}

/**
 * De-scoped notification hook. It delivers no notification and plays no sound.
 *
 * `useGlobalHandoffNotification` (mounted once by `GlobalNotificationListener`)
 * is the single delivery owner for every completed handoff-to-user, main and
 * ephemeral, including the open chatroom. `ConversationPanel` no longer mounts
 * this hook. It stays exported with its original signature so the delivery
 * regression test can mount both hooks together and prove one delivery.
 *
 * Rules that apply to delivery:
 *
 * 1. **Single delivery owner.** The global listener delivers every completed
 *    handoff-to-user notification and sound.
 * 2. **Visible-tab rule.** A visible tab notifies, including the open visible
 *    chatroom.
 * 3. **Repeat-handoff rule.** Each completed handoff advances `handoffEventAt`
 *    and notifies, also while the previous handoff is still unread.
 * 4. **Page-load rule.** A handoff at or before page start does not notify. A
 *    handoff that resolves after page start notifies once.
 * 5. **Mark-as-read rule.** A read action keeps a pending handoff and the event
 *    marker. The queue-empty resolve notifies.
 * 6. **Blocked-notification notice.** The app shows the notice when the browser
 *    blocks notifications and still plays the sound.
 *
 * `useNotificationBlockedReason` is the only owner of permission requests.
 */
export function useHandoffNotification(
  _messages: readonly NotifiableMessage[],
  _chatroomId: string,
  _chatroom?: HandoffNotificationContentInput
): void {
  // Delivery moved to `useGlobalHandoffNotification`.
}
