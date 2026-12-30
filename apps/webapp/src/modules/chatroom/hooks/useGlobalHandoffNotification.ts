'use client';

import { useEffect, useRef } from 'react';

import { buildHandoffNotificationContent } from './handoffNotificationContent';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';
import { usePrivacyModeActive } from '../context/PrivacyModeContext';
import { showNotification } from '../utils/showNotification';

/** Minimum interval between notifications for one tag (ms). */
const NOTIFICATION_THROTTLE_MS = 3000;

interface DeliveryState {
  /** Last done event marker handled for each chatroom. */
  lastEventAtByChatroom: Map<string, number>;
  /** Last `hasUnreadHandoff` value seen for each chatroom. */
  lastUnreadHandoffByChatroom: Map<string, boolean>;
  /** False until the first defined target list arrives. */
  hasTargetBaseline: boolean;
  /** Delivery time of the last notification for each tag. */
  lastDeliveredAtByTag: Map<string, number>;
  /** Events waiting for the end of their tag's throttle window. */
  pendingByTag: Map<string, HandoffNotificationTarget[]>;
  timer: ReturnType<typeof setTimeout> | null;
  /** Latest privacy mode, so a delayed delivery masks a sensitive branch. */
  privacyModeActive: boolean;
}

function createDeliveryState(): DeliveryState {
  return {
    lastEventAtByChatroom: new Map(),
    lastUnreadHandoffByChatroom: new Map(),
    hasTargetBaseline: false,
    lastDeliveredAtByTag: new Map(),
    pendingByTag: new Map(),
    timer: null,
    privacyModeActive: false,
  };
}

/**
 * The later of page start and the last handled marker is the baseline for a
 * new done event.
 */
function markerBaseline(chatroomId: string, pageStartedAt: number, state: DeliveryState): number {
  const handled = state.lastEventAtByChatroom.get(chatroomId);
  if (handled === undefined) return pageStartedAt;
  return Math.max(pageStartedAt, handled);
}

/** A target without a marker keeps one notification per unread period after the baseline. */
function isLegacyEdgeEvent(target: HandoffNotificationTarget, state: DeliveryState): boolean {
  if (!state.hasTargetBaseline) return false;
  if (!target.hasUnreadHandoff) return false;
  return state.lastUnreadHandoffByChatroom.get(target._id) !== true;
}

function isNewHandoffEvent(
  target: HandoffNotificationTarget,
  pageStartedAt: number,
  state: DeliveryState
): boolean {
  if (target.handoffEventAt === undefined) return isLegacyEdgeEvent(target, state);
  return target.handoffEventAt > markerBaseline(target._id, pageStartedAt, state);
}

function markEventHandled(target: HandoffNotificationTarget, state: DeliveryState): void {
  if (target.handoffEventAt !== undefined) {
    state.lastEventAtByChatroom.set(target._id, target.handoffEventAt);
  }
}

function collectNewEvents(
  targets: HandoffNotificationTarget[],
  pageStartedAt: number,
  state: DeliveryState
): HandoffNotificationTarget[] {
  const nextUnreadHandoff = new Map<string, boolean>();
  const events: HandoffNotificationTarget[] = [];

  for (const target of targets) {
    nextUnreadHandoff.set(target._id, target.hasUnreadHandoff);
    if (isNewHandoffEvent(target, pageStartedAt, state)) {
      events.push(target);
      markEventHandled(target, state);
    }
  }

  state.lastUnreadHandoffByChatroom = nextUnreadHandoff;
  state.hasTargetBaseline = true;
  return events;
}

function enqueueHandoff(target: HandoffNotificationTarget, state: DeliveryState): void {
  const tag = `chatroom-handoff-${target._id}`;
  const queue = state.pendingByTag.get(tag);
  if (queue) {
    queue.push(target);
    return;
  }
  state.pendingByTag.set(tag, [target]);
}

/** Returns the time a tag's throttle window ends, or null when the tag is not throttled. */
function throttleDueAt(lastDeliveredAt: number | undefined, now: number): number | null {
  if (lastDeliveredAt === undefined) return null;
  const dueAt = lastDeliveredAt + NOTIFICATION_THROTTLE_MS;
  return now < dueAt ? dueAt : null;
}

/**
 * Delivers one due notification for a tag. Returns the next due time for the
 * tag, or null when its queue is empty.
 */
function deliverDueForTag(
  tag: string,
  queue: HandoffNotificationTarget[],
  state: DeliveryState
): number | null {
  const now = Date.now();
  const dueAt = throttleDueAt(state.lastDeliveredAtByTag.get(tag), now);
  if (dueAt !== null) return dueAt;

  const target = queue.shift();
  if (target === undefined) return null;

  state.lastDeliveredAtByTag.set(tag, now);
  const { title, body } = buildHandoffNotificationContent(target, state.privacyModeActive);
  showNotification(title, body, tag, target._id);
  return queue.length > 0 ? now + NOTIFICATION_THROTTLE_MS : null;
}

function earliest(first: number | null, second: number): number {
  return first === null ? second : Math.min(first, second);
}

function scheduleNextFlush(state: DeliveryState, dueAt: number | null): void {
  if (state.timer !== null) clearTimeout(state.timer);
  state.timer =
    dueAt === null ? null : setTimeout(() => flushPending(state), Math.max(0, dueAt - Date.now()));
}

function flushPending(state: DeliveryState): void {
  let nextWakeAt: number | null = null;

  for (const [tag, queue] of state.pendingByTag) {
    const dueAt = deliverDueForTag(tag, queue, state);
    if (dueAt === null) state.pendingByTag.delete(tag);
    else nextWakeAt = earliest(nextWakeAt, dueAt);
  }

  scheduleNextFlush(state, nextWakeAt);
}

function processTargets(
  state: DeliveryState,
  pageStartedAt: number,
  targets: HandoffNotificationTarget[]
): void {
  const events = collectNewEvents(targets, pageStartedAt, state);
  for (const target of events) enqueueHandoff(target, state);
  if (state.pendingByTag.size > 0) flushPending(state);
}

function disposeDelivery(state: DeliveryState): void {
  if (state.timer !== null) clearTimeout(state.timer);
  state.timer = null;
}

/**
 * Single delivery owner for done event notifications and the notification
 * sound.
 *
 * A chatroom is done when it has no current task (`pending`, `acknowledged`,
 * `in_progress`) and no queued message. Agent work records one done event when
 * it moves the chatroom into the done state: a daemon task completion that
 * empties the work queue, and a handoff-to-user with an empty queue. A pending
 * handoff resolved by the same completion is one event. An owner action that
 * empties the work queue (delete, force-complete, or close all acknowledged)
 * records no done event; a pending handoff it resolves still notifies.
 *
 * Monitors every owned chatroom, main and ephemeral, through the listing
 * context's combined target list. Mount it once in the app shell
 * (`GlobalNotificationListener`). This hook is the only delivery owner for
 * done event notifications and sound. The per-chatroom message watcher
 * (`useHandoffNotification`) is deleted, and `ConversationPanel` does not
 * deliver a notification or a sound.
 *
 * Rules:
 *
 * 1. **Visible tabs notify.** Tab visibility never suppresses a notification.
 *    A done event in the open visible chatroom notifies here.
 * 2. **One notification per done event.** `handoffEventAt` is the done event
 *    marker. Each done event advances the marker, so a repeat event in a
 *    chatroom that is still unread notifies again. A target without a marker
 *    (a pre-marker row or the listing fallback) keeps one notification per
 *    unread period.
 * 3. **Page-start baseline.** The mount time of this hook is page start. A
 *    marker at or before page start does not notify. A marker after page start
 *    notifies once, also before the first defined target list arrives.
 * 4. **Throttle delays; it never discards.** A per-tag window of 3000 ms
 *    delays a notification and keeps it queued until the window elapses.
 * 5. **Mark-as-read keeps the done event.** A read action clears the unread
 *    flag only. The backend keeps `handoffEventAt` and a pending handoff, so
 *    the queue-empty resolve advances the marker and this hook notifies.
 * 6. **Blocked browser notifications.** `showNotification` checks
 *    `Notification.permission`, uses the window `Notification` fallback when no
 *    service worker controller exists, and always plays the sound. The
 *    blocked-notification notice reports the state; `useNotificationBlockedReason`
 *    is the only owner of `Notification.requestPermission()`.
 * 7. **Privacy mask.** The title masks a sensitive ephemeral child branch while
 *    privacy mode is on, and shows the real branch while privacy mode is off.
 *    A notification that waits in the throttle window uses the privacy mode
 *    that is current when it fires.
 *
 * Done-event filtering: only a done event triggers a notification, not general
 * chatroom activity. The title comes from `buildHandoffNotificationContent`
 * and the body stays `Tasks complete`.
 *
 * Limitation: delivery relies on the client-side Convex subscription. Offline
 * push notifications need a server-side Web Push implementation.
 */
export function useGlobalHandoffNotification(targets: HandoffNotificationTarget[] | undefined) {
  const privacyModeActive = usePrivacyModeActive();
  const stateRef = useRef<DeliveryState | null>(null);
  if (stateRef.current === null) stateRef.current = createDeliveryState();
  const pageStartedAtRef = useRef<number | null>(null);
  if (pageStartedAtRef.current === null) pageStartedAtRef.current = Date.now();
  const state = stateRef.current;
  const pageStartedAt = pageStartedAtRef.current;

  useEffect(() => {
    state.privacyModeActive = privacyModeActive;
  }, [state, privacyModeActive]);

  useEffect(() => {
    if (!targets) return;
    processTargets(state, pageStartedAt, targets);
  }, [targets, state, pageStartedAt]);

  useEffect(() => () => disposeDelivery(state), [state]);
}
