import { describe, expect, it, vi } from 'vitest';

import { createNotificationChannel } from './notification-channel.js';

describe('createNotificationChannel', () => {
  it('publishes to listeners synchronously in registration order', () => {
    const channel = createNotificationChannel<string>('test');
    const calls: string[] = [];
    channel.subscribe((value) => calls.push(`first:${value}`));
    channel.subscribe((value) => calls.push(`second:${value}`));

    channel.publish('snapshot');
    expect(calls).toEqual(['first:snapshot', 'second:snapshot']);
  });

  it('unsubscribes one listener only, and a second unsubscribe is a no-op', () => {
    const channel = createNotificationChannel<string>('test');
    const kept = vi.fn();
    const removed = vi.fn();
    channel.subscribe(kept);
    const off = channel.subscribe(removed);

    off();
    off();
    channel.publish('snapshot');
    expect(kept).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('isolates a throwing listener so later listeners still run', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const channel = createNotificationChannel<string>('task-status');
      const after = vi.fn();
      channel.subscribe(() => {
        throw new Error('listener boom');
      });
      channel.subscribe(after);

      channel.publish('snapshot');
      expect(after).toHaveBeenCalledWith('snapshot');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[inbound:task-status] listener failed: listener boom')
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('tracks the listener count across subscribe and unsubscribe', () => {
    const channel = createNotificationChannel<string>('test');
    expect(channel.listenerCount()).toBe(0);
    const offFirst = channel.subscribe(() => {});
    channel.subscribe(() => {});
    expect(channel.listenerCount()).toBe(2);
    offFirst();
    expect(channel.listenerCount()).toBe(1);
  });

  it('returns from publish before an async listener promise settles', async () => {
    const channel = createNotificationChannel<string>('test');
    let settled = false;
    channel.subscribe(() => {
      void Promise.resolve().then(() => {
        settled = true;
      });
    });

    channel.publish('snapshot');
    expect(settled).toBe(false);
  });
});
