/**
 * Status checks display rules.
 *
 * Classifies check runs into display buckets, reads their trailing status word,
 * and builds the colorized summary segments for the mobile checks section.
 * The failure policy mirrors `aggregateCheckState` in the CLI git reader.
 */

import type { CommitStatusSummary } from '../types/git';

export type CheckRun = CommitStatusSummary['checkRuns'][number];
export type CheckBucket = 'failure' | 'pending' | 'skipped' | 'success';

/** Number of success rows shown before the toggle button. */
export const SUCCESS_PREVIEW_COUNT = 3;

export interface GroupedCheckRuns {
  failures: CheckRun[];
  pending: CheckRun[];
  skipped: CheckRun[];
  successes: CheckRun[];
}

export interface CheckSummarySegment {
  tone: CheckBucket;
  /** Exact render text: "N failed" | "N running" | "N skipped" | "N passed". */
  text: string;
  count: number;
}

const CONCLUSION_BUCKETS: Record<string, CheckBucket> = {
  success: 'success',
  failure: 'failure',
  timed_out: 'failure',
  error: 'failure',
  cancelled: 'failure',
};

/** Display order for summary segments and row groups. */
const BUCKET_ORDER: readonly CheckBucket[] = ['failure', 'pending', 'skipped', 'success'];

interface BucketSpec {
  field: keyof GroupedCheckRuns;
  /** Segment noun, for example "failed" in "3 failed". */
  noun: string;
}

const BUCKET_SPEC: Record<CheckBucket, BucketSpec> = {
  failure: { field: 'failures', noun: 'failed' },
  pending: { field: 'pending', noun: 'running' },
  skipped: { field: 'skipped', noun: 'skipped' },
  success: { field: 'successes', noun: 'passed' },
};

/** Classifies a check run into its display bucket. */
export function classifyCheckRun(run: CheckRun): CheckBucket {
  if (run.status !== 'completed') return 'pending';
  return CONCLUSION_BUCKETS[run.conclusion ?? ''] ?? 'skipped';
}

/** Groups check runs by bucket and keeps the input order inside each bucket. */
export function groupCheckRuns(runs: CheckRun[]): GroupedCheckRuns {
  const grouped: GroupedCheckRuns = {
    failures: [],
    pending: [],
    skipped: [],
    successes: [],
  };
  for (const run of runs) {
    grouped[BUCKET_SPEC[classifyCheckRun(run)].field].push(run);
  }
  return grouped;
}

/** Trailing status word for a row. Same wording as the desktop popover. */
export function getCheckStatusLabel(run: CheckRun): string {
  if (run.status !== 'completed') return run.status;
  return run.conclusion ?? 'unknown';
}

/** Non-zero segments only, ordered failure, pending, skipped, success. */
export function getCheckSummarySegments(grouped: GroupedCheckRuns): CheckSummarySegment[] {
  return BUCKET_ORDER.flatMap((tone) => {
    const { field, noun } = BUCKET_SPEC[tone];
    const count = grouped[field].length;
    if (count === 0) return [];
    return [{ tone, text: `${count} ${noun}`, count }];
  });
}
