/**
 * Observed command runs — the local run sets the command process host reads while it flushes logs.
 *
 * The inbound log-observer feed owns the Convex watch. This module holds the per-session observed-run
 * state and applies feed snapshots to it. `entry/` creates one instance and hands it to the process host.
 */

import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** One command run with an active log observer. */
export interface ObservedRun {
  readonly runId: string;
  readonly pendingFullOutputSync: boolean;
}

/** One accepted snapshot of the command runs with active log observers. */
export interface ObservedRunsSnapshot {
  readonly kind: 'snapshot';
  readonly runs: readonly ObservedRun[];
}

/** Feeds a snapshot each time the observed-run set changes. */
export interface ObservedRunsFeedPort {
  subscribe(listener: (snapshot: ObservedRunsSnapshot) => void): () => void;
}

/** Observed-run state for one daemon session. */
export interface ObservedRunsState {
  /** True when log tail flushes must sync this run. */
  isRunLogObserved(runId: string): boolean;
  /** Consumes the one-shot request to flush the full output of a run. */
  consumePendingFullSync(runId: string): boolean;
  /** Replaces the observed-run sets with one feed snapshot. */
  applySnapshot(runs: readonly ObservedRun[]): void;
  /** Drops every observed run. */
  clear(): void;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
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

function logObserverSetChangeIfNeeded(
  currentObserved: ReadonlySet<string>,
  currentPending: ReadonlySet<string>,
  nextObserved: ReadonlySet<string>,
  nextPending: ReadonlySet<string>
): void {
  if (setsEqual(currentObserved, nextObserved) && setsEqual(currentPending, nextPending)) {
    return;
  }

  const runSummaries = [...nextObserved].map(formatRunIdShort).join(', ') || 'none';
  console.log(
    `[${formatTimestamp()}] 📜 Log observers updated: ${nextObserved.size} run(s) [${runSummaries}] pendingFull=${nextPending.size}`
  );
}

/** Creates the observed-run state for one daemon session. */
export function createObservedRunsState(): ObservedRunsState {
  const observedRunIds = new Set<string>();
  const pendingFullSyncRunIds = new Set<string>();

  return {
    isRunLogObserved(runId) {
      return observedRunIds.has(runId);
    },
    consumePendingFullSync(runId) {
      if (!pendingFullSyncRunIds.has(runId)) return false;
      pendingFullSyncRunIds.delete(runId);
      return true;
    },
    applySnapshot(runs) {
      const { observed, pending } = splitObservedRuns(runs);
      logObserverSetChangeIfNeeded(observedRunIds, pendingFullSyncRunIds, observed, pending);
      observedRunIds.clear();
      pendingFullSyncRunIds.clear();
      for (const id of observed) observedRunIds.add(id);
      for (const id of pending) pendingFullSyncRunIds.add(id);
    },
    clear() {
      observedRunIds.clear();
      pendingFullSyncRunIds.clear();
    },
  };
}

/** Subscribes the observed-run state to the log-observer feed; the feed owns the Convex watch. */
export function observeCommandRuns(
  state: ObservedRunsState,
  feed: ObservedRunsFeedPort
): { stop: () => void } {
  const unsubscribe = feed.subscribe((notification) => {
    state.applySnapshot(notification.runs);
  });

  console.log(`[${formatTimestamp()}] 📜 Log-observer subscription started`);

  return {
    stop: () => {
      unsubscribe();
      state.clear();
      console.log(`[${formatTimestamp()}] 📜 Log-observer subscription stopped`);
    },
  };
}
