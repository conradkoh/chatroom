// fallow-ignore-file complexity
/**
 * Pure planning policy for one page of the machine action stream.
 *
 * The stream is a per-machine sequence starting after the durable cursor.
 * A page may contain:
 * - a gap (a missing `seq`): only the contiguous prefix before it can run;
 * - a lane run: consecutive entries with concurrency lanes can overlap across
 *   different lanes while entries in the same lane stay in order;
 * - a barrier: any entry without a lane waits for all prior work and blocks
 *   every entry after it until it finishes.
 *
 * This module contains no I/O or state. The stream consumer feeds pages here
 * and executes the returned steps in order.
 */

import type { MachineActionStreamEntryLike } from '../../../domain/entities/machine-action-stream.js';

/** One entry together with its concurrency lane key. */
export interface MachineActionLaneEntry<TEntry extends MachineActionStreamEntryLike> {
  readonly entry: TEntry;
  readonly laneKey: string;
}

/** One ordered execution unit: a concurrent lane run or a single barrier entry. */
export type MachineActionApplyStep<TEntry extends MachineActionStreamEntryLike> =
  | { readonly kind: 'lane-run'; readonly entries: readonly MachineActionLaneEntry<TEntry>[] }
  | { readonly kind: 'barrier'; readonly entry: TEntry };

/** Contiguous steps planned from one page, stopping at the first sequence gap. */
export interface MachineActionPagePlan<TEntry extends MachineActionStreamEntryLike> {
  readonly steps: readonly MachineActionApplyStep<TEntry>[];
  readonly reachedGap: boolean;
}

/** Result of applying the planned steps of one page. */
export interface MachineActionPageOutcome {
  readonly appliedAny: boolean;
  readonly reachedGap: boolean;
}

/**
 * Collects the contiguous lane entries starting at `startIndex`.
 * A gap, a non-sequential entry, or a barrier ends the run.
 */
function collectLaneRun<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  startIndex: number,
  startSeq: number,
  laneKeyOf: (entry: TEntry) => string | undefined
): MachineActionLaneEntry<TEntry>[] {
  const run: MachineActionLaneEntry<TEntry>[] = [];
  for (let index = startIndex; index < entries.length; index += 1) {
    const candidate = entries[index];
    if (candidate === undefined || candidate.seq !== startSeq + run.length) break;
    const laneKey = laneKeyOf(candidate);
    if (laneKey === undefined) break;
    run.push({ entry: candidate, laneKey });
  }
  return run;
}

/** Builds the step starting at `startIndex`: a lane run, or the barrier entry there. */
function nextStep<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  startIndex: number,
  startSeq: number,
  laneKeyOf: (entry: TEntry) => string | undefined
): MachineActionApplyStep<TEntry> {
  const laneEntries = collectLaneRun(entries, startIndex, startSeq, laneKeyOf);
  if (laneEntries.length > 0) return { kind: 'lane-run', entries: laneEntries };
  const entry = entries[startIndex];
  if (entry === undefined) throw new Error('Cannot plan a barrier past the end of a page');
  return { kind: 'barrier', entry };
}

function stepLength<TEntry extends MachineActionStreamEntryLike>(
  step: MachineActionApplyStep<TEntry>
): number {
  return step.kind === 'barrier' ? 1 : step.entries.length;
}

/**
 * Plans every contiguous step after `cursorSeq` in one page.
 *
 * Entries at or below the cursor are ignored (replay). The first missing
 * sequence stops planning and reports `reachedGap` so the caller holds the
 * cursor until the gap is filled.
 */
export function planMachineActionStreamPage<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  cursorSeq: number,
  laneKeyOf: (entry: TEntry) => string | undefined
): MachineActionPagePlan<TEntry> {
  const steps: MachineActionApplyStep<TEntry>[] = [];
  let index = 0;
  let nextSeq = cursorSeq + 1;
  while (index < entries.length) {
    const entry = entries[index];
    if (entry === undefined) break;
    if (entry.seq < nextSeq) {
      index += 1;
      continue;
    }
    if (entry.seq > nextSeq) return { steps, reachedGap: true };
    const step = nextStep(entries, index, nextSeq, laneKeyOf);
    steps.push(step);
    const length = stepLength(step);
    index += length;
    nextSeq += length;
  }
  return { steps, reachedGap: false };
}

/**
 * True when reading more pages of the same sync cannot advance the prefix:
 * the page is the last one, stalled (nothing applied), or stopped at a gap.
 */
export function shouldStopMachineActionStreamPaging(
  outcome: MachineActionPageOutcome,
  hasMore: boolean
): boolean {
  return !hasMore || !outcome.appliedAny || outcome.reachedGap;
}
