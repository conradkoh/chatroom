/**
 * Observed-run state for command-run log tail sync.
 *
 * The inbound log-observer feed in `inbound/state-feed/log-observer-feed.ts` owns the Convex
 * watch. This handler keeps the local observer sets so tail flushes run only for watched runs,
 * without polling on a fixed interval.
 */

import type {
  LogObserverFeed,
  ObservedRun,
} from '../../../inbound/state-feed/log-observer-feed.js';
import { formatTimestamp } from '../../daemon-utils.js';

const observedRunIds = new Set<string>();
const pendingFullSyncRunIds = new Set<string>();

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function formatRunIdShort(runId: string): string {
  return runId.length > 8 ? `${runId.slice(0, 8)}…` : runId;
}

function splitObservedRuns(runs: readonly ObservedRun[]): {
  observed: Set<string>;
  pending: Set<string>;
} {
  const observed = new Set<string>();
  const pending = new Set<string>();
  for (const run of runs) {
    observed.add(run.runId);
    if (run.pendingFullOutputSync) {
      pending.add(run.runId);
    }
  }
  return { observed, pending };
}

function logObserverSetChangeIfNeeded(runs: readonly ObservedRun[]): void {
  const { observed: nextObserved, pending: nextPending } = splitObservedRuns(runs);

  if (setsEqual(observedRunIds, nextObserved) && setsEqual(pendingFullSyncRunIds, nextPending)) {
    return;
  }

  const runSummaries = [...nextObserved].map(formatRunIdShort).join(', ') || 'none';
  console.log(
    `[${formatTimestamp()}] 📜 Log observers updated: ${nextObserved.size} run(s) [${runSummaries}] pendingFull=${nextPending.size}`
  );
}

function applyObservedRuns(runs: readonly ObservedRun[]): void {
  logObserverSetChangeIfNeeded(runs);
  const { observed, pending } = splitObservedRuns(runs);
  observedRunIds.clear();
  pendingFullSyncRunIds.clear();
  for (const id of observed) observedRunIds.add(id);
  for (const id of pending) pendingFullSyncRunIds.add(id);
}

export function isRunLogObserved(runId: string): boolean {
  return observedRunIds.has(runId);
}

export function consumePendingFullSync(runId: string): boolean {
  if (!pendingFullSyncRunIds.has(runId)) return false;
  pendingFullSyncRunIds.delete(runId);
  return true;
}

/** Subscribes the observed-run state to the log-observer feed; the feed owns the Convex watch. */
export function startLogObserverSubscription(feed: LogObserverFeed): { stop: () => void } {
  const unsubscribe = feed.subscribe((notification) => {
    applyObservedRuns(notification.runs);
  });

  console.log(`[${formatTimestamp()}] 📜 Log-observer subscription started`);

  return {
    stop: () => {
      unsubscribe();
      observedRunIds.clear();
      pendingFullSyncRunIds.clear();
      console.log(`[${formatTimestamp()}] 📜 Log-observer subscription stopped`);
    },
  };
}
