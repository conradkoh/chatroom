import { describe, expect, it } from 'vitest';

import {
  deriveNotificationBlockedReason,
  NOTIFICATION_BLOCKED_COPY,
  type NotificationBlockedInput,
  type NotificationBlockedReason,
} from './notificationBlockedReason';

const base: NotificationBlockedInput = {
  hasNotificationApi: true,
  permission: 'granted',
  hasServiceWorkerController: true,
  windowFallbackFailed: false,
};

describe('deriveNotificationBlockedReason', () => {
  it('returns unsupported when the Notification API is missing', () => {
    expect(
      deriveNotificationBlockedReason({
        ...base,
        hasNotificationApi: false,
        permission: 'default',
      })
    ).toBe('unsupported');
  });

  it('returns permission-denied for denied even with a controller', () => {
    expect(deriveNotificationBlockedReason({ ...base, permission: 'denied' })).toBe(
      'permission-denied'
    );
  });

  it('returns permission-default for default even with a controller', () => {
    expect(deriveNotificationBlockedReason({ ...base, permission: 'default' })).toBe(
      'permission-default'
    );
  });

  it('returns null for granted with a controller whatever the fallback flag is', () => {
    expect(deriveNotificationBlockedReason({ ...base, windowFallbackFailed: false })).toBeNull();
    expect(deriveNotificationBlockedReason({ ...base, windowFallbackFailed: true })).toBeNull();
  });

  it('returns null for granted without a controller when the window fallback did not fail', () => {
    expect(
      deriveNotificationBlockedReason({ ...base, hasServiceWorkerController: false })
    ).toBeNull();
  });

  it('returns no-delivery-path for granted without a controller when the window fallback failed', () => {
    expect(
      deriveNotificationBlockedReason({
        ...base,
        hasServiceWorkerController: false,
        windowFallbackFailed: true,
      })
    ).toBe('no-delivery-path');
  });
});

const BLOCKED_REASONS: NotificationBlockedReason[] = [
  'permission-denied',
  'permission-default',
  'unsupported',
  'no-delivery-path',
];

describe('NOTIFICATION_BLOCKED_COPY', () => {
  it('covers the four blocked reasons', () => {
    expect(Object.keys(NOTIFICATION_BLOCKED_COPY).sort()).toEqual([...BLOCKED_REASONS].sort());
  });

  it('pins the exact copy for each blocked reason', () => {
    expect(NOTIFICATION_BLOCKED_COPY).toEqual({
      'permission-denied': {
        label: 'Notifications blocked',
        message:
          "Open this site's browser settings, set Notifications to Allow, then reload. Sound alerts still play.",
        action: null,
        actionLabel: null,
      },
      'permission-default': {
        label: 'Notifications not allowed',
        message:
          'Select Allow notifications and accept the browser prompt. Sound alerts still play.',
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
    });
  });

  it('ends every message with the sound sentence and fits two 60-character lines', () => {
    // The design prose says 111 characters. The pinned table's longest message
    // is `unsupported` at 115 characters. The table is authoritative and 115
    // still fits two 60-character lines at 360 px.
    for (const reason of BLOCKED_REASONS) {
      const { message } = NOTIFICATION_BLOCKED_COPY[reason];
      expect(message.endsWith('Sound alerts still play.')).toBe(true);
      expect(message.length).toBeLessThanOrEqual(120);
    }
  });

  it('offers the Allow notifications action only in permission-default', () => {
    for (const reason of BLOCKED_REASONS) {
      const copy = NOTIFICATION_BLOCKED_COPY[reason];
      expect(copy.action === 'request-permission').toBe(reason === 'permission-default');
      expect(copy.actionLabel === null).toBe(reason !== 'permission-default');
    }
  });
});
