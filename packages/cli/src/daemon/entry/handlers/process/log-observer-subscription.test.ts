import { describe, expect, it, vi } from 'vitest';

import {
  consumePendingFullSync,
  isRunLogObserved,
  startLogObserverSubscription,
} from './log-observer-subscription.js';
import type {
  LogObserverFeed,
  LogObserverFeedNotification,
} from '../../../inbound/state-feed/log-observer-feed.js';

function fakeFeed() {
  let listener: ((notification: LogObserverFeedNotification) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const feed: LogObserverFeed = {
    subscribe(next) {
      listener = next;
      return unsubscribe;
    },
  };
  return {
    feed,
    unsubscribe,
    push(runs: LogObserverFeedNotification['runs']) {
      if (listener === null) throw new Error('log-observer handler is not subscribed');
      listener({ kind: 'snapshot', runs });
    },
  };
}

describe('log-observer handler', () => {
  it('applies a snapshot, replaces the sets on a newer snapshot, and clears on stop', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const source = fakeFeed();
      const handle = startLogObserverSubscription(source.feed);

      source.push([
        { runId: 'run-1', pendingFullOutputSync: true },
        { runId: 'run-2', pendingFullOutputSync: false },
      ]);
      expect(isRunLogObserved('run-1')).toBe(true);
      expect(isRunLogObserved('run-2')).toBe(true);
      expect(consumePendingFullSync('run-1')).toBe(true);
      expect(consumePendingFullSync('run-1')).toBe(false);
      expect(consumePendingFullSync('run-2')).toBe(false);

      source.push([{ runId: 'run-2', pendingFullOutputSync: false }]);
      expect(isRunLogObserved('run-1')).toBe(false);
      expect(isRunLogObserved('run-2')).toBe(true);

      handle.stop();
      expect(source.unsubscribe).toHaveBeenCalledOnce();
      expect(isRunLogObserved('run-1')).toBe(false);
      expect(isRunLogObserved('run-2')).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});
