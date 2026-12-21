import type { FeedListener, Unsubscribe } from './types.js';

export interface NotificationChannel<TNotification> {
  /** Registers a listener. Notifications arrive in registration order. */
  subscribe(listener: FeedListener<TNotification>): Unsubscribe;
  /** Calls every listener synchronously. It never awaits listener work. */
  publish(notification: TNotification): void;
  /** Current listener count. The feed uses it to start and stop the watch. */
  listenerCount(): number;
}

export function createNotificationChannel<TNotification>(
  name: string
): NotificationChannel<TNotification> {
  const listeners = new Set<FeedListener<TNotification>>();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(notification) {
      for (const listener of [...listeners]) {
        try {
          listener(notification);
        } catch (error) {
          console.warn(
            `[sync:${name}] listener failed: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
    },
    listenerCount: () => listeners.size,
  };
}
