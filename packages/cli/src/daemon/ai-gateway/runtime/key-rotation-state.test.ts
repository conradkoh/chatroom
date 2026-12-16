import { describe, expect, it } from 'vitest';

import { AIGatewayKeyRotationState, MAX_RECENT_KEY_ROTATIONS } from './key-rotation-state.js';
import type { KeyRotationEventView } from '../types.js';

function event(
  overrides: Partial<Omit<KeyRotationEventView, 'id'>> = {}
): Omit<KeyRotationEventView, 'id'> {
  return {
    at: '2026-01-01T00:00:00.000Z',
    model: 'deepseek-v4.1-flash',
    connectionId: 'c1',
    connectionLabel: 'Primary',
    failureKind: 'rate_limit',
    outcome: 'success',
    retryTargetConnectionId: 'c2',
    retryTargetLabel: 'Secondary',
    ...overrides,
  };
}

describe('AIGatewayKeyRotationState', () => {
  it('increments the total and returns the recorded event with an id', () => {
    const state = new AIGatewayKeyRotationState();
    const first = state.record(event());
    expect(first.total).toBe(1);
    expect(first.event.id).toEqual(expect.any(String));
    expect(first.event).toMatchObject({
      model: 'deepseek-v4.1-flash',
      connectionId: 'c1',
      connectionLabel: 'Primary',
      failureKind: 'rate_limit',
      outcome: 'success',
      retryTargetConnectionId: 'c2',
      retryTargetLabel: 'Secondary',
    });
    const second = state.record(event({ outcome: 'failure' }));
    expect(second.total).toBe(2);
    expect(second.event.id).not.toBe(first.event.id);
    expect(state.getView().total).toBe(2);
  });

  it('keeps the newest 100 events first while continuing to count', () => {
    const state = new AIGatewayKeyRotationState();
    for (let index = 1; index <= MAX_RECENT_KEY_ROTATIONS + 1; index += 1) {
      state.record(
        event({
          connectionId: `c${index}`,
          at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        })
      );
    }
    const view = state.getView();
    expect(view.total).toBe(101);
    expect(view.recent).toHaveLength(MAX_RECENT_KEY_ROTATIONS);
    expect(view.recent[0]?.connectionId).toBe('c101');
    expect(view.recent.at(-1)?.connectionId).toBe('c2');
    expect(view.recent.some((entry) => entry.connectionId === 'c1')).toBe(false);
  });

  it('resets the total and recent list', () => {
    const state = new AIGatewayKeyRotationState();
    state.record(event());
    state.record(event());
    state.reset();
    expect(state.getView()).toEqual({ total: 0, recent: [] });
  });

  it('returns defensive copies of events and view entries', () => {
    const state = new AIGatewayKeyRotationState();
    const input = event();
    const recorded = state.record(input);
    input.connectionLabel = 'Mutated';
    recorded.event.connectionLabel = 'Mutated';

    const view = state.getView();
    expect(view.recent[0]?.connectionLabel).toBe('Primary');
    view.recent[0]!.connectionLabel = 'Mutated view';
    view.recent.push(recorded.event);
    expect(state.getView().recent).toHaveLength(1);
    expect(state.getView().recent[0]?.connectionLabel).toBe('Primary');
  });

  it('keeps optional metadata only when supplied', () => {
    const state = new AIGatewayKeyRotationState();
    const recorded = state.record({
      at: '2026-01-01T00:00:00.000Z',
      model: 'deepseek-v4.1-flash',
      connectionId: 'c1',
      connectionLabel: 'Primary',
      failureKind: 'quota',
      outcome: 'no_next',
    });
    expect(recorded.event).not.toHaveProperty('sessionKey');
    expect(recorded.event).not.toHaveProperty('retryTargetConnectionId');
    expect(recorded.event).not.toHaveProperty('retryTargetLabel');
    expect(recorded.event.failureKind).toBe('quota');
    expect(recorded.event.outcome).toBe('no_next');
  });
});
