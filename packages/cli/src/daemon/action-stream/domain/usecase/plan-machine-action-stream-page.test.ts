import { describe, expect, test } from 'vitest';

import {
  planMachineActionStreamPage,
  shouldStopMachineActionStreamPaging,
} from './plan-machine-action-stream-page.js';
import type { MachineActionStreamEntryLike } from '../../../domain/entities/machine-action-stream.js';

interface TestEntry extends MachineActionStreamEntryLike {
  readonly tag: string;
}

function entry(seq: number, tag = `e${seq}`): TestEntry {
  return { seq, kind: 'test', tag };
}

describe('planMachineActionStreamPage', () => {
  test('plans lane runs, barriers, and stops at the first sequence gap', () => {
    const entries = [entry(1, 'lane-a'), entry(2, 'lane-a'), entry(3, 'barrier'), entry(5, 'gap')];
    const laneOf = (candidate: TestEntry): string | undefined =>
      candidate.tag === 'barrier' || candidate.tag === 'gap' ? undefined : 'lane-a';

    const plan = planMachineActionStreamPage(entries, 0, laneOf);

    expect(plan.reachedGap).toBe(true);
    expect(plan.steps).toEqual([
      {
        kind: 'lane-run',
        entries: [
          { entry: entries[0], laneKey: 'lane-a' },
          { entry: entries[1], laneKey: 'lane-a' },
        ],
      },
      { kind: 'barrier', entry: entries[2] },
    ]);
  });

  test('ignores entries at or below the cursor and plans a complete prefix', () => {
    const plan = planMachineActionStreamPage(
      [entry(1), entry(3, 'barrier'), entry(4)],
      2,
      (candidate) => (candidate.tag === 'barrier' ? undefined : 'lane-a')
    );

    expect(plan.reachedGap).toBe(false);
    expect(plan.steps).toEqual([
      { kind: 'barrier', entry: entry(3, 'barrier') },
      { kind: 'lane-run', entries: [{ entry: entry(4), laneKey: 'lane-a' }] },
    ]);
  });
});

describe('shouldStopMachineActionStreamPaging', () => {
  test('stops at the last page, a stalled page, or a gap', () => {
    expect(
      shouldStopMachineActionStreamPaging({ appliedAny: true, reachedGap: false }, false)
    ).toBe(true);
    expect(
      shouldStopMachineActionStreamPaging({ appliedAny: false, reachedGap: false }, true)
    ).toBe(true);
    expect(shouldStopMachineActionStreamPaging({ appliedAny: true, reachedGap: true }, true)).toBe(
      true
    );
    expect(shouldStopMachineActionStreamPaging({ appliedAny: true, reachedGap: false }, true)).toBe(
      false
    );
  });
});
