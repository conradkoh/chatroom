'use client';

import { useSyncExternalStore } from 'react';

import {
  deriveNotificationBlockedReason,
  WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT,
  type NotificationBlockedReason,
} from '../utils/notificationBlockedReason';

export interface NotificationBlockedState {
  reason: NotificationBlockedReason | null;
  isRequesting: boolean;
  outcome: 'none' | 'default' | 'denied' | 'granted';
  /** Stable identity. No-op when the API is missing or a request is in flight. */
  requestPermission: () => void;
}

type RequestOutcome = NotificationBlockedState['outcome'];

const RESTING_STATE: NotificationBlockedState = {
  reason: null,
  isRequesting: false,
  outcome: 'none',
  requestPermission,
};

let snapshot: NotificationBlockedState = RESTING_STATE;
let isRequesting = false;
let outcome: RequestOutcome = 'none';
let windowFallbackFailed = false;
/** Increments when the store tears down, so an in-flight request cannot write back. */
let storeEpoch = 0;
let teardown: (() => void) | null = null;
const listeners = new Set<() => void>();

function hasNotificationApi(): boolean {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

function hasServiceWorkerController(): boolean {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  return Boolean(navigator.serviceWorker?.controller);
}

function readReason(): NotificationBlockedReason | null {
  const apiPresent = hasNotificationApi();
  return deriveNotificationBlockedReason({
    hasNotificationApi: apiPresent,
    permission: apiPresent ? window.Notification.permission : 'default',
    hasServiceWorkerController: hasServiceWorkerController(),
    windowFallbackFailed,
  });
}

function isSameState(reason: NotificationBlockedReason | null): boolean {
  return (
    snapshot.reason === reason &&
    snapshot.isRequesting === isRequesting &&
    snapshot.outcome === outcome
  );
}

/** Re-derives the reason and notifies subscribers only when a field changed. */
function publish(): void {
  const reason = readReason();
  if (isSameState(reason)) return;
  snapshot = { reason, isRequesting, outcome, requestPermission };
  for (const listener of listeners) listener();
}

function normalizeOutcome(result: NotificationPermission | undefined): RequestOutcome {
  return result === 'granted' || result === 'denied' ? result : 'default';
}

function requestFromBrowser(finish: (result: RequestOutcome) => void): void {
  try {
    Promise.resolve(window.Notification.requestPermission()).then(
      (result) => finish(normalizeOutcome(result)),
      () => finish('default')
    );
  } catch {
    finish('default');
  }
}

/**
 * Runs one permission request. The mount request passes `recordOutcome: false`
 * so a dismissed prompt never shows the outcome line before the user acts.
 */
function runPermissionRequest(recordOutcome: boolean): void {
  if (!hasNotificationApi() || isRequesting) return;

  const epoch = storeEpoch;
  isRequesting = true;
  if (recordOutcome) outcome = 'none';
  publish();

  requestFromBrowser((result) => {
    if (epoch !== storeEpoch) return;
    isRequesting = false;
    if (recordOutcome) outcome = result;
    publish();
  });
}

function requestPermission(): void {
  runPermissionRequest(true);
}

function watchServiceWorker(addDisposer: (dispose: () => void) => void): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const serviceWorker = navigator.serviceWorker;
  if (!serviceWorker) return;
  const onControllerChange = () => publish();
  serviceWorker.addEventListener('controllerchange', onControllerChange);
  addDisposer(() => serviceWorker.removeEventListener('controllerchange', onControllerChange));
}

function watchWindowEvents(addDisposer: (dispose: () => void) => void): void {
  const onFocus = () => publish();
  window.addEventListener('focus', onFocus);
  addDisposer(() => window.removeEventListener('focus', onFocus));

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') publish();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  addDisposer(() => document.removeEventListener('visibilitychange', onVisibilityChange));

  const onFallbackFailed = () => {
    windowFallbackFailed = true;
    publish();
  };
  window.addEventListener(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT, onFallbackFailed);
  addDisposer(() =>
    window.removeEventListener(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT, onFallbackFailed)
  );
}

function watchPermissions(
  addDisposer: (dispose: () => void) => void,
  isDisposed: () => boolean
): void {
  try {
    if (typeof navigator === 'undefined' || !('permissions' in navigator)) return;
    navigator.permissions
      .query({ name: 'notifications' })
      .then((status) => {
        if (isDisposed()) return;
        const onChange = () => publish();
        status.addEventListener('change', onChange);
        addDisposer(() => status.removeEventListener('change', onChange));
      })
      .catch(() => {});
  } catch {
    // Permissions API unavailable in this browser.
  }
}

function attachPermissionRequest(addDisposer: (dispose: () => void) => void): void {
  runPermissionRequest(false);

  const onFirstGesture = () => {
    disposeGestureListeners();
    requestPermission();
  };
  function disposeGestureListeners() {
    window.removeEventListener('pointerdown', onFirstGesture, true);
    window.removeEventListener('keydown', onFirstGesture, true);
  }
  window.addEventListener('pointerdown', onFirstGesture, true);
  window.addEventListener('keydown', onFirstGesture, true);
  addDisposer(disposeGestureListeners);
}

/**
 * Registers the browser listeners for the blocked-notification state and the
 * mount-time permission request. Returns the cleanup for every listener added.
 */
function startStore(): () => void {
  const disposers: (() => void)[] = [];
  let disposed = false;
  const addDisposer = (dispose: () => void) => {
    disposers.push(dispose);
  };

  watchServiceWorker(addDisposer);
  watchWindowEvents(addDisposer);
  watchPermissions(addDisposer, () => disposed);

  if (hasNotificationApi() && window.Notification.permission === 'default') {
    attachPermissionRequest(addDisposer);
  }

  publish();

  return () => {
    disposed = true;
    for (const dispose of disposers.splice(0)) dispose();
  };
}

/** Clears the transient state so a later mount does not show a stale outcome. */
function resetTransientState(): void {
  storeEpoch += 1;
  isRequesting = false;
  outcome = 'none';
  snapshot = RESTING_STATE;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (teardown === null) {
    teardown = startStore();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && teardown !== null) {
      teardown();
      teardown = null;
      resetTransientState();
    }
  };
}

function getSnapshot(): NotificationBlockedState {
  return snapshot;
}

function getServerSnapshot(): NotificationBlockedState {
  return RESTING_STATE;
}

/**
 * Single owner of `Notification.requestPermission()` and of the blocked
 * notification state. The server snapshot and first client paint are
 * `{ reason: null, isRequesting: false, outcome: 'none' }`; the browser state
 * is derived after mount.
 */
export function useNotificationBlockedReason(): NotificationBlockedState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
