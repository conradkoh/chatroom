'use client';

/**
 * Shared notification utility for sending browser notifications.
 *
 * Prefers the Service Worker notification API (via postMessage) for richer
 * notification support. Falls back to window.Notification when the SW is
 * not available.
 *
 * The sound plays before every delivery branch, including when the browser
 * blocks the notification.
 */

import { WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT } from './notificationBlockedReason';
import { playNotificationSound } from './playNotificationSound';

/**
 * Sends a notification via the Service Worker if permitted and controlled,
 * otherwise falls back to the window Notification API.
 *
 * @param chatroomId - Chatroom ID to navigate to when notification is clicked
 */
export function showNotification(
  title: string,
  body: string,
  tag: string,
  chatroomId?: string
): void {
  if (typeof window === 'undefined') return;

  playNotificationSound();

  const hasPermission = 'Notification' in window && Notification.permission === 'granted';

  if (hasPermission && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: 'SHOW_NOTIFICATION',
      payload: { title, body, tag, chatroomId },
    });
    return;
  }

  if (hasPermission) {
    try {
      const notification = new Notification(title, { body, tag });
      setTimeout(() => notification.close(), 5000);
      notification.onclick = () => {
        window.focus();
        if (chatroomId) {
          window.location.href = `/app/chatroom?id=${chatroomId}`;
        }
        notification.close();
      };
    } catch {
      window.dispatchEvent(new CustomEvent(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT));
    }
  }
}
