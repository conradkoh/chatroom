'use client';

import { useEffect, useRef } from 'react';

import { buildHandoffNotificationContent } from './handoffNotificationContent';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';
import { usePrivacyModeActive } from '../context/PrivacyModeContext';
import { showNotification } from '../utils/showNotification';

/** Minimum interval between notifications (ms). */
const NOTIFICATION_THROTTLE_MS = 3000;

/**
 * Global notification hook that fires browser notifications when an agent
 * hands off to the user in any chatroom.
 *
 * Unlike `useHandoffNotification` (which only watches the currently viewed
 * chatroom's messages), this hook monitors ALL owned chatrooms, main and
 * ephemeral, through the listing context's combined target list and fires
 * notifications specifically for handoff-to-user messages. `undefined` means
 * the sources are still loading, so no baseline is taken yet.
 *
 * ## Design decisions (WhatsApp Web-inspired):
 *
 * 1. **Notify regardless of tab focus** — WhatsApp Web shows notifications
 *    even when the tab is visible. Users may have the tab open but not be
 *    actively looking at it. We follow the same pattern. The tab being visible
 *    does NOT suppress notifications.
 *
 * 2. **Catch-up on visibility change** — Browsers throttle background tabs,
 *    which delays Convex subscription updates. When the tab regains focus,
 *    we immediately check for missed unread transitions and fire any
 *    pending notifications. This addresses the "delayed notification" issue.
 *
 * 3. **Transition detection, not state polling** — We track previous
 *    hasUnreadHandoff state per chatroom and only notify on false→true
 *    transitions, preventing duplicate notifications for the same handoff.
 *
 * 4. **Handoff-only filtering** — Only handoff-to-user messages trigger
 *    notifications, not general chatroom activity (e.g., agent-to-agent
 *    messages, progress updates, etc.).
 *
 * 5. **Simplified copy** — Each handoff shows the chatroom name with body
 *    `Tasks complete`. One notification per chatroom, throttled per tag.
 *
 * ## Limitations:
 *
 * This approach still relies on the client-side Convex subscription being
 * active. For truly background/offline push notifications (like WhatsApp
 * mobile), a server-side Web Push implementation would be needed. That
 * requires a push subscription endpoint (e.g. Firebase Cloud Messaging)
 * and server-side push on message creation.
 *
 * Mount this once at the app layout level (not per-chatroom).
 */
export function useGlobalHandoffNotification(targets: HandoffNotificationTarget[] | undefined) {
  const privacyModeActive = usePrivacyModeActive();
  const prevHandoffMapRef = useRef<Map<string, boolean> | null>(null);
  const isInitialLoadRef = useRef(true);
  const lastNotificationByTagRef = useRef<Map<string, number> | null>(null);

  // Request notification permission on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('Notification' in window)) return;

    if (Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }, []);

  /**
   * Core notification logic: detect chatrooms with new handoff-to-user and fire notification.
   * Extracted so it can be called both from the subscription effect and the
   * visibility-change catch-up handler.
   */
  const processHandoffTransitions = (currentTargets: HandoffNotificationTarget[]) => {
    const newlyHandedOff: HandoffNotificationTarget[] = [];
    const nextMap = new Map<string, boolean>();

    for (const target of currentTargets) {
      nextMap.set(target._id, target.hasUnreadHandoff);

      const wasHandedOff = prevHandoffMapRef.current?.get(target._id) ?? false;
      if (target.hasUnreadHandoff && !wasHandedOff) {
        newlyHandedOff.push(target);
      }
    }

    prevHandoffMapRef.current = nextMap;

    // Fire one notification per chatroom with new handoff-to-user
    if (newlyHandedOff.length > 0) {
      const now = Date.now();

      for (const target of newlyHandedOff) {
        const tag = `chatroom-handoff-${target._id}`;
        const lastTagTime = lastNotificationByTagRef.current?.get(tag) ?? 0;
        if (now - lastTagTime < NOTIFICATION_THROTTLE_MS) continue;

        (lastNotificationByTagRef.current ??= new Map()).set(tag, now);
        const { title, body } = buildHandoffNotificationContent(target, privacyModeActive);
        showNotification(title, body, tag, target._id);
      }
    }
  };

  // Catch-up on tab visibility change: when the tab becomes visible again,
  // the Convex subscription will soon deliver fresh data. However, we also
  // need to check the current state in case the subscription already updated
  // while we were throttled in the background.
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      if (!document.hidden && targets && !isInitialLoadRef.current) {
        // Tab just became visible — process any missed transitions
        processHandoffTransitions(targets);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [targets, privacyModeActive]);

  // Watch targets for handoff transitions (primary path)
  useEffect(() => {
    if (!targets) return;

    // On initial load, snapshot current state without notifying
    if (isInitialLoadRef.current) {
      const initialMap = new Map<string, boolean>();
      for (const target of targets) {
        initialMap.set(target._id, target.hasUnreadHandoff);
      }
      prevHandoffMapRef.current = initialMap;
      isInitialLoadRef.current = false;
      return;
    }

    processHandoffTransitions(targets);
  }, [targets, privacyModeActive]);
}
