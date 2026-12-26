import { describe, expect, it, vi } from 'vitest';

import {
  createObservedRunsState,
  observeCommandRuns,
  type ObservedRunsFeedPort,
  type ObservedRunsSnapshot,
} from './observe-command-runs.js';

function fakeFeed() {
  let listener: ((notification: ObservedRunsSnapshot) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const feed: ObservedRunsFeedPort = {
    subscribe(next) {
      listener = next;
      return unsubscribe;
    },
  };
  return {
    feed,
    unsubscribe,
    push(runs: ObservedRunsSnapshot['runs']) {
      if (listener === null) throw new Error('log-observer handler is not subscribed');
      listener({ kind: 'snapshot', runs });
    },
  };
}

describe('log-observer handler', () => {
  it('applies a snapshot, replaces the sets on a newer snapshot, and clears on stop', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const state = createObservedRunsState();
      const source = fakeFeed();
      const handle = observeCommandRuns(state, source.feed);

      source.push([
        { runId: 'run-1', pendingFullOutputSync: true },
        { runId: 'run-2', pendingFullOutputSync: false },
      ]);
      expect(state.isRunLogObserved('run-1')).toBe(true);
      expect(state.isRunLogObserved('run-2')).toBe(true);
      expect(state.consumePendingFullSync('run-1')).toBe(true);
      expect(state.consumePendingFullSync('run-1')).toBe(false);
      expect(state.consumePendingFullSync('run-2')).toBe(false);

      source.push([{ runId: 'run-2', pendingFullOutputSync: false }]);
      expect(state.isRunLogObserved('run-1')).toBe(false);
      expect(state.isRunLogObserved('run-2')).toBe(true);

      handle.stop();
      expect(source.unsubscribe).toHaveBeenCalledOnce();
      expect(state.isRunLogObserved('run-1')).toBe(false);
      expect(state.isRunLogObserved('run-2')).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});
