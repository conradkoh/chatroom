import { describe, expect, it } from 'vitest';

import {
  SUCCESS_PREVIEW_COUNT,
  classifyCheckRun,
  getCheckStatusLabel,
  getCheckSummarySegments,
  groupCheckRuns,
  type CheckRun,
} from './statusChecks';

function run(overrides: Partial<CheckRun> = {}): CheckRun {
  return { name: 'unit', status: 'completed', conclusion: 'success', ...overrides };
}

describe('statusChecks', () => {
  it('previews three success rows before the toggle', () => {
    expect(SUCCESS_PREVIEW_COUNT).toBe(3);
  });

  describe('classifyCheckRun', () => {
    it.each(['in_progress', 'queued'])('maps status %s to pending', (status) => {
      expect(classifyCheckRun(run({ status, conclusion: null }))).toBe('pending');
    });

    it('maps a completed success run to success', () => {
      expect(classifyCheckRun(run({ conclusion: 'success' }))).toBe('success');
    });

    it.each(['failure', 'timed_out', 'error', 'cancelled'])(
      'maps a completed %s run to failure',
      (conclusion) => {
        expect(classifyCheckRun(run({ conclusion }))).toBe('failure');
      }
    );

    it('classifies a completed cancelled run as failure and counts it in the failed segment', () => {
      const cancelled = run({ name: 'deploy', conclusion: 'cancelled' });

      expect(classifyCheckRun(cancelled)).toBe('failure');
      expect(getCheckSummarySegments(groupCheckRuns([cancelled]))).toEqual([
        { tone: 'failure', text: '1 failed', count: 1 },
      ]);
    });

    it.each(['skipped', 'neutral', 'stale', null])(
      'maps a completed %s run to skipped',
      (conclusion) => {
        expect(classifyCheckRun(run({ conclusion }))).toBe('skipped');
      }
    );
  });

  describe('groupCheckRuns', () => {
    it('sorts runs into buckets and keeps input order inside each bucket', () => {
      const runs = [
        run({ name: 'success-a' }),
        run({ name: 'failure-a', conclusion: 'failure' }),
        run({ name: 'pending-a', status: 'in_progress', conclusion: null }),
        run({ name: 'failure-b', conclusion: 'timed_out' }),
        run({ name: 'success-b' }),
        run({ name: 'skipped-a', conclusion: 'skipped' }),
      ];

      const grouped = groupCheckRuns(runs);

      expect(grouped.failures.map((item) => item.name)).toEqual(['failure-a', 'failure-b']);
      expect(grouped.pending.map((item) => item.name)).toEqual(['pending-a']);
      expect(grouped.skipped.map((item) => item.name)).toEqual(['skipped-a']);
      expect(grouped.successes.map((item) => item.name)).toEqual(['success-a', 'success-b']);
    });
  });

  describe('getCheckStatusLabel', () => {
    it('returns the conclusion for a completed run', () => {
      expect(getCheckStatusLabel(run({ conclusion: 'failure' }))).toBe('failure');
    });

    it('returns unknown when a completed run has no conclusion', () => {
      expect(getCheckStatusLabel(run({ conclusion: null }))).toBe('unknown');
    });

    it('returns the status while the run is still in progress', () => {
      expect(getCheckStatusLabel(run({ status: 'in_progress', conclusion: null }))).toBe(
        'in_progress'
      );
    });
  });

  describe('getCheckSummarySegments', () => {
    it('returns non-zero segments ordered failure, pending, skipped, success', () => {
      const grouped = groupCheckRuns([
        ...Array.from({ length: 5 }, (_, index) => run({ name: `success-${index}` })),
        ...Array.from({ length: 3 }, (_, index) =>
          run({ name: `failure-${index}`, conclusion: 'failure' })
        ),
        run({ name: 'pending', status: 'in_progress', conclusion: null }),
      ]);

      expect(getCheckSummarySegments(grouped)).toEqual([
        { tone: 'failure', text: '3 failed', count: 3 },
        { tone: 'pending', text: '1 running', count: 1 },
        { tone: 'success', text: '5 passed', count: 5 },
      ]);
    });

    it('includes the skipped segment when skipped runs exist', () => {
      const grouped = groupCheckRuns([run({ conclusion: 'skipped' })]);

      expect(getCheckSummarySegments(grouped)).toEqual([
        { tone: 'skipped', text: '1 skipped', count: 1 },
      ]);
    });

    it('returns no segments when every bucket is empty', () => {
      expect(
        getCheckSummarySegments({ failures: [], pending: [], skipped: [], successes: [] })
      ).toEqual([]);
    });
  });
});
