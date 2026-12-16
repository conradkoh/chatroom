import { randomUUID } from 'node:crypto';

import type { TrafficEntryView, TrafficSummaryView, TrafficView } from '../types.js';

// fallow-ignore-next-line unused-export
export const MAX_RECENT_TRAFFIC = 100;

function emptySummary(): TrafficSummaryView {
  return { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 };
}

function cloneEntry(entry: TrafficEntryView): TrafficEntryView {
  return {
    ...entry,
    attempts: entry.attempts.map((attempt) => ({ ...attempt })),
  };
}

/**
 * Volatile traffic counters and a bounded recent-request list for one daemon run.
 * Stores operational metadata only and never persists.
 */
export class AIGatewayTrafficState {
  private summary = emptySummary();
  private recent: TrafficEntryView[] = [];

  reset(): void {
    this.summary = emptySummary();
    this.recent = [];
  }

  // fallow-ignore-next-line unused-class-member
  record(input: Omit<TrafficEntryView, 'id'>): {
    summary: TrafficSummaryView;
    entry: TrafficEntryView;
  } {
    const entry: TrafficEntryView = {
      id: randomUUID(),
      ...input,
      attempts: input.attempts.map((attempt) => ({ ...attempt })),
    };
    this.recent.unshift(entry);
    if (this.recent.length > MAX_RECENT_TRAFFIC) {
      this.recent.splice(MAX_RECENT_TRAFFIC);
    }
    this.updateSummary(entry);
    return { summary: { ...this.summary }, entry: cloneEntry(entry) };
  }

  getView(): TrafficView {
    return {
      summary: { ...this.summary },
      recent: this.recent.map(cloneEntry),
    };
  }

  private updateSummary(entry: TrafficEntryView): void {
    this.summary = { ...this.summary, total: this.summary.total + 1 };
    if (entry.outcome === 'success') {
      this.summary.firstAttemptSuccess += 1;
      return;
    }
    if (entry.outcome === 'failover_success') {
      this.summary.failoverSuccess += 1;
      return;
    }
    this.summary.failed += 1;
  }
}
