'use client';

import { useChatroomListing } from '@/modules/chatroom/context/ChatroomListingContext';
import { useGlobalHandoffNotification } from '@/modules/chatroom/hooks/useGlobalHandoffNotification';
import { useServiceWorkerNavigation } from '@/modules/chatroom/hooks/useServiceWorkerNavigation';

/**
 * Invisible component that mounts the global notification hook.
 *
 * Must be rendered inside ChatroomListingProvider so it can access
 * the chatroom listing context. Fires browser notifications when
 * any owned chatroom, main or ephemeral, gets a handoff — regardless
 * of tab focus state.
 *
 * Renders nothing — side-effects only.
 */
export function GlobalNotificationListener() {
  const { handoffNotificationTargets } = useChatroomListing();
  useGlobalHandoffNotification(handoffNotificationTargets);
  useServiceWorkerNavigation();
  return null;
}
