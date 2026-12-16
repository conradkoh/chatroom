import { describe, expect, it } from 'vitest';

import { AIGatewayTrafficState, MAX_RECENT_TRAFFIC } from './traffic-state.js';
import type { TrafficEntryView, TrafficOutcome } from '../types.js';

function entry(
  overrides: Partial<Omit<TrafficEntryView, 'id'>> = {}
): Omit<TrafficEntryView, 'id'> {
  return {
    at: '2026-01-01T00:00:00.000Z',
    model: 'deepseek-v4.1-flash',
    outcome: 'success',
    attempts: [{ connectionId: 'c1', label: 'Primary', status: 200 }],
    httpStatus: 200,
    latencyMs: 25,
    ...overrides,
  };
}

describe('AIGatewayTrafficState', () => {
  it.each<
    [TrafficOutcome, { firstAttemptSuccess: number; failoverSuccess: number; failed: number }]
  >([
    ['success', { firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 }],
    ['failover_success', { firstAttemptSuccess: 0, failoverSuccess: 1, failed: 0 }],
    ['all_failed', { firstAttemptSuccess: 0, failoverSuccess: 0, failed: 1 }],
    ['unconfigured', { firstAttemptSuccess: 0, failoverSuccess: 0, failed: 1 }],
    ['client_error', { firstAttemptSuccess: 0, failoverSuccess: 0, failed: 1 }],
    ['aborted', { firstAttemptSuccess: 0, failoverSuccess: 0, failed: 1 }],
  ])('maps outcome %s to the counters', (outcome, expected) => {
    const state = new AIGatewayTrafficState();
    const recorded = state.record(entry({ outcome }));

    expect(recorded.summary).toEqual({ total: 1, ...expected });
    expect(state.getView().summary).toEqual({ total: 1, ...expected });
  });

  it('keeps the newest 100 entries first', () => {
    const state = new AIGatewayTrafficState();
    for (let index = 1; index <= MAX_RECENT_TRAFFIC + 1; index += 1) {
      state.record(
        entry({
          at: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
          model: `model-${index}`,
        })
      );
    }

    const view = state.getView();
    expect(view.summary.total).toBe(101);
    expect(view.summary.firstAttemptSuccess).toBe(101);
    expect(view.recent).toHaveLength(MAX_RECENT_TRAFFIC);
    expect(view.recent[0]?.model).toBe('model-101');
    expect(view.recent.at(-1)?.model).toBe('model-2');
    expect(view.recent.some((item) => item.model === 'model-1')).toBe(false);
  });

  it('resets counters and recent entries', () => {
    const state = new AIGatewayTrafficState();
    state.record(entry());
    expect(state.getView().summary.total).toBe(1);
    expect(state.getView().recent).toHaveLength(1);

    state.reset();
    expect(state.getView()).toEqual({
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    });
  });

  it('returns defensive copies of summaries, entries, and attempts', () => {
    const state = new AIGatewayTrafficState();
    const input = entry();
    const recorded = state.record(input);
    input.attempts.push({ connectionId: 'mutated', label: 'Mutated' });
    recorded.entry.attempts.push({ connectionId: 'mutated', label: 'Mutated' });
    recorded.summary.total = 99;

    const view = state.getView();
    expect(view.summary.total).toBe(1);
    expect(view.recent).toHaveLength(1);
    expect(view.recent[0]?.attempts).toEqual([
      { connectionId: 'c1', label: 'Primary', status: 200 },
    ]);

    view.recent[0]!.attempts.push({ connectionId: 'mutated', label: 'Mutated' });
    view.recent[0]!.model = 'mutated';
    view.recent.push(recorded.entry);
    view.summary.total = 99;
    expect(state.getView().summary.total).toBe(1);
    expect(state.getView().recent).toHaveLength(1);
    expect(state.getView().recent[0]?.model).toBe('deepseek-v4.1-flash');
    expect(state.getView().recent[0]?.attempts).toHaveLength(1);
  });

  it('assigns unique ids and keeps optional metadata only when supplied', () => {
    const state = new AIGatewayTrafficState();
    const first = state.record(entry({ sessionKey: 'hashed-session' }));
    const second = state.record({
      at: '2026-01-01T00:00:01.000Z',
      model: 'deepseek-v4.1-flash',
      outcome: 'aborted',
      attempts: [],
      latencyMs: 0,
    });
    expect(first.entry.id).not.toBe(second.entry.id);
    expect(first.entry.sessionKey).toBe('hashed-session');
    expect(second.entry).not.toHaveProperty('httpStatus');
    expect(second.entry.attempts).toEqual([]);
  });
});
