/**
 * Blocked-notification state, copy, and the window event that reports a failed
 * window `Notification` fallback.
 *
 * Pure module: it reads no browser API at import time.
 */

export type NotificationBlockedReason =
  'permission-denied' | 'permission-default' | 'unsupported' | 'no-delivery-path';

export type NotificationBlockedAction = 'request-permission' | null;

export interface NotificationBlockedInput {
  /** `typeof Notification === 'function'`. */
  hasNotificationApi: boolean;
  /** `'denied'`, `'default'`, or `'granted'`. Pass `'default'` when the API is absent. */
  permission: NotificationPermission;
  /** `'serviceWorker' in navigator && Boolean(navigator.serviceWorker.controller)`. */
  hasServiceWorkerController: boolean;
  /** True after a window `Notification` construction threw in this tab. */
  windowFallbackFailed: boolean;
}

export interface NotificationBlockedCopy {
  /** DOM text; CSS uppercases it. */
  label: string;
  /** Full message, including the trailing sound sentence. */
  message: string;
  action: NotificationBlockedAction;
  actionLabel: string | null;
}

/** Dispatched on `window` by `showNotification` when `new Notification(...)` throws. */
export const WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT = 'chatroom:window-notification-unavailable';

/** Inline line shown after an explicit request resolves to `'default'`. */
export const REQUEST_NOT_GRANTED_MESSAGE = 'Permission not granted. Try again.';

const PERMISSION_REASON: Partial<Record<NotificationPermission, NotificationBlockedReason>> = {
  denied: 'permission-denied',
  default: 'permission-default',
};

/** A granted permission without a controller reaches no delivery path once the window fallback fails. */
function deriveGrantedReason(input: NotificationBlockedInput): NotificationBlockedReason | null {
  const usesWindowFallback = !input.hasServiceWorkerController;
  return usesWindowFallback && input.windowFallbackFailed ? 'no-delivery-path' : null;
}

/**
 * Returns the blocked reason for the current browser state, or `null` when
 * notifications can be delivered.
 */
export function deriveNotificationBlockedReason(
  input: NotificationBlockedInput
): NotificationBlockedReason | null {
  if (!input.hasNotificationApi) return 'unsupported';
  return PERMISSION_REASON[input.permission] ?? deriveGrantedReason(input);
}

/** Fixed copy for each blocked reason. Every message ends with the sound sentence. */
export const NOTIFICATION_BLOCKED_COPY: Record<NotificationBlockedReason, NotificationBlockedCopy> =
  {
    'permission-denied': {
      label: 'Notifications blocked',
      message:
        "Open this site's browser settings, set Notifications to Allow, then reload. Sound alerts still play.",
      action: null,
      actionLabel: null,
    },
    'permission-default': {
      label: 'Notifications not allowed',
      message: 'Select Allow notifications and accept the browser prompt. Sound alerts still play.',
      action: 'request-permission',
      actionLabel: 'Allow notifications',
    },
    unsupported: {
      label: 'Notifications blocked',
      message:
        'This browser does not support notifications. Open the app in a browser that supports them. Sound alerts still play.',
      action: null,
      actionLabel: null,
    },
    'no-delivery-path': {
      label: 'Notifications blocked',
      message:
        'Notifications cannot be shown right now. Reload the page to reconnect them. Sound alerts still play.',
      action: null,
      actionLabel: null,
    },
  };
