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

describe('NOTIFICATION_BLOCKED_COPY', () => {
  const reasons = Object.keys(NOTIFICATION_BLOCKED_COPY) as NotificationBlockedReason[];

  it('covers the four blocked reasons', () => {
    expect([...reasons].sort()).toEqual([
      'no-delivery-path',
      'permission-default',
      'permission-denied',
      'unsupported',
    ]);
  });

  it('ends every message with the sound sentence and fits two 60-character lines', () => {
    for (const reason of reasons) {
      const { message } = NOTIFICATION_BLOCKED_COPY[reason];
      expect(message.endsWith('Sound alerts still play.')).toBe(true);
      expect(message.length).toBeLessThanOrEqual(120);
    }
  });

  it('offers the Allow notifications action only in permission-default', () => {
    for (const reason of reasons) {
      const copy = NOTIFICATION_BLOCKED_COPY[reason];
      expect(copy.action === 'request-permission').toBe(reason === 'permission-default');
      expect(copy.actionLabel === null).toBe(reason !== 'permission-default');
    }
  });
});
