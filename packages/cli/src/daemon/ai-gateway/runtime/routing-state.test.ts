import { describe, expect, it } from 'vitest';

import { AiGatewayRoutingState } from './routing-state.js';
import type { StoredConfig, StoredConnection } from '../config/schema.js';

const NOW = 1_800_000_000_000;

function connection(id: string, enabled = true): StoredConnection {
  return {
    id,
    label: id.toUpperCase(),
    apiKey: `key-${id}-secret`,
    enabled,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function config(connections: StoredConnection[], precedence: string[]): StoredConfig {
  return {
    version: 1,
    connections,
    precedence: { model: precedence },
  };
}

describe('AiGatewayRoutingState candidates and pins', () => {
  it('uses precedence order for new sessions and puts a valid pin first', () => {
    const state = new AiGatewayRoutingState();
    const a = connection('a');
    const b = connection('b');
    const c = connection('c');
    const cfg = config([a, b, c], ['a', 'b', 'c']);

    const fresh = state.getCandidates('model', 'session-1', cfg, NOW);
    expect(fresh.pinned).toBeUndefined();
    expect(fresh.eligible.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);

    state.setPin('model', 'session-1', 'b');
    const pinned = state.getCandidates('model', 'session-1', cfg, NOW);
    expect(pinned.pinned).toBe('b');
    expect(pinned.eligible.map((entry) => entry.id)).toEqual(['b', 'a', 'c']);

    // A precedence reorder never moves a valid pin for an existing session.
    const reordered = config([a, b, c], ['c', 'a', 'b']);
    expect(
      state.getCandidates('model', 'session-1', reordered, NOW).eligible.map((e) => e.id)
    ).toEqual(['b', 'c', 'a']);
    // New sessions follow the new order.
    expect(
      state.getCandidates('model', 'session-2', reordered, NOW).eligible.map((e) => e.id)
    ).toEqual(['c', 'a', 'b']);
  });

  it('ignores pins for disabled, deleted, or removed connections without duplicating candidates', () => {
    const state = new AiGatewayRoutingState();
    const a = connection('a');
    const b = connection('b');
    const cfg = config([a, b], ['a', 'a', 'b']);
    state.setPin('model', 'session-1', 'b');

    expect(state.getCandidates('model', 'session-1', cfg, NOW).eligible.map((e) => e.id)).toEqual([
      'b',
      'a',
    ]);

    state.invalidateModelPin('model', 'b');
    expect(state.getPinnedConnection('model', 'session-1')).toBeUndefined();
    expect(
      state
        .getCandidates('model', 'session-1', config([a, b], ['a', 'b']), NOW)
        .eligible.map((e) => e.id)
    ).toEqual(['a', 'b']);

    state.setPin('model', 'session-1', 'b');
    const disabled = config([a, connection('b', false)], ['a', 'b']);
    const candidates = state.getCandidates('model', 'session-1', disabled, NOW);
    expect(candidates.pinned).toBeUndefined();
    expect(candidates.eligible.map((e) => e.id)).toEqual(['a']);
  });

  it('keeps concurrent session pins on different connections', () => {
    const state = new AiGatewayRoutingState();
    const a = connection('a');
    const b = connection('b');
    const cfg = config([a, b], ['a', 'b']);
    state.setPin('model', 'session-1', 'a');
    state.setPin('model', 'session-2', 'b');

    expect(state.getCandidates('model', 'session-1', cfg, NOW).eligible.map((e) => e.id)).toEqual([
      'a',
      'b',
    ]);
    expect(state.getCandidates('model', 'session-2', cfg, NOW).eligible.map((e) => e.id)).toEqual([
      'b',
      'a',
    ]);
  });

  it('invalidateConnection removes pins across all models', () => {
    const state = new AiGatewayRoutingState();
    state.setPin('model-1', 's1', 'b');
    state.setPin('model-2', 's2', 'b');
    state.setPin('model-2', 's3', 'a');
    state.invalidateConnection('b');
    expect(state.getPinnedConnection('model-1', 's1')).toBeUndefined();
    expect(state.getPinnedConnection('model-2', 's2')).toBeUndefined();
    expect(state.getPinnedConnection('model-2', 's3')).toBe('a');
  });

  it('does not pin when the session key is undefined', () => {
    const state = new AiGatewayRoutingState();
    state.setPin('model', undefined, 'a');
    expect(state.getPinnedConnection('model', undefined)).toBeUndefined();
  });

  it('bounds session pins per model and evicts the least recently used session', () => {
    const state = new AiGatewayRoutingState();
    state.setPin('model', 'session-0', 'a');
    for (let index = 1; index <= 1000; index += 1) {
      state.setPin('model', `session-${index}`, 'b');
    }
    expect(state.getPinnedConnection('model', 'session-0')).toBeUndefined();
    expect(state.getPinnedConnection('model', 'session-1')).toBe('b');
    expect(state.getPinnedConnection('model', 'session-1000')).toBe('b');

    // Touching an old session refreshes it, so the cap evicts the next oldest.
    state.setPin('model', 'session-1', 'a');
    state.setPin('model', 'session-1001', 'b');
    expect(state.getPinnedConnection('model', 'session-1')).toBe('a');
    expect(state.getPinnedConnection('model', 'session-2')).toBeUndefined();
    expect(state.getPinnedConnection('model', 'session-1001')).toBe('b');
  });
});

describe('AiGatewayRoutingState health and cooldowns', () => {
  it('skips cooling connections and restores them after the cooldown expires', () => {
    const state = new AiGatewayRoutingState();
    const a = connection('a');
    const b = connection('b');
    const cfg = config([a, b], ['a', 'b']);
    state.setPin('model', 'session-1', 'a');

    state.recordFailure('a', 'rate_limit', 'HTTP 429', NOW, NOW + 60_000);
    const during = state.getCandidates('model', 'session-1', cfg, NOW);
    expect(during.pinned).toBe('a');
    expect(during.eligible.map((e) => e.id)).toEqual(['b']);
    expect(during.cooling.map((e) => e.id)).toEqual(['a']);
    expect(state.getStatus('a', NOW)).toMatchObject({
      health: 'cooling_down',
      lastFailureKind: 'rate_limit',
      lastFailureReason: 'HTTP 429',
      cooldownUntil: new Date(NOW + 60_000).toISOString(),
    });

    const after = state.getCandidates('model', 'session-1', cfg, NOW + 60_001);
    expect(after.eligible.map((e) => e.id)).toEqual(['a', 'b']);
    expect(after.cooling).toEqual([]);
    expect(state.getStatus('a', NOW + 60_001)).toMatchObject({
      health: 'ready',
      lastFailureKind: 'rate_limit',
    });
  });

  it('reports error without a cooldown and returns to ready on success', () => {
    const state = new AiGatewayRoutingState();
    const a = connection('a');
    state.recordFailure('a', 'auth', 'HTTP 401', NOW);
    expect(state.getStatus('a', NOW)).toEqual({
      connectionId: 'a',
      health: 'error',
      lastFailureKind: 'auth',
      lastFailureReason: 'HTTP 401',
      lastFailureAt: new Date(NOW).toISOString(),
    });
    const candidates = state.getCandidates('model', undefined, config([a], ['a']), NOW);
    expect(candidates.eligible.map((e) => e.id)).toEqual(['a']);

    state.recordSuccess('a');
    expect(state.getStatus('a', NOW)).toEqual({ connectionId: 'a', health: 'ready' });
  });

  it('preserves an active cooldown when a concurrent failure has no hint and keeps the later cooldown', () => {
    const state = new AiGatewayRoutingState();
    const firstCooldown = NOW + 60_000;
    state.recordFailure('a', 'rate_limit', 'HTTP 429', NOW, firstCooldown);

    // A concurrent failure without a cooldown hint must not clear the active cooldown.
    state.recordFailure('a', 'auth', 'HTTP 401', NOW + 1);
    expect(state.getStatus('a', NOW + 1)).toMatchObject({
      connectionId: 'a',
      health: 'cooling_down',
      lastFailureKind: 'auth',
      lastFailureReason: 'HTTP 401',
      cooldownUntil: new Date(firstCooldown).toISOString(),
    });

    // An earlier cooldown does not shorten the active one.
    state.recordFailure('a', 'rate_limit', 'HTTP 429', NOW + 2, NOW + 30_000);
    expect(state.getStatus('a', NOW + 2)).toMatchObject({
      health: 'cooling_down',
      cooldownUntil: new Date(firstCooldown).toISOString(),
    });

    // A later cooldown extends the active one.
    const laterCooldown = NOW + 120_000;
    state.recordFailure('a', 'quota', 'quota exhausted', NOW + 3, laterCooldown);
    expect(state.getStatus('a', NOW + 3)).toMatchObject({
      health: 'cooling_down',
      lastFailureKind: 'quota',
      cooldownUntil: new Date(laterCooldown).toISOString(),
    });

    // An expired cooldown is not preserved by a new failure without a hint.
    state.recordFailure('a', 'overload', 'HTTP 503', laterCooldown + 1);
    expect(state.getStatus('a', laterCooldown + 1)).toEqual({
      connectionId: 'a',
      health: 'error',
      lastFailureKind: 'overload',
      lastFailureReason: 'HTTP 503',
      lastFailureAt: new Date(laterCooldown + 1).toISOString(),
    });
  });
});

describe('AiGatewayRoutingState failover ring', () => {
  it('returns newest-first events and bounds the ring to 100 entries', () => {
    const state = new AiGatewayRoutingState();
    const ids: string[] = [];
    for (let index = 0; index < 105; index += 1) {
      const event = state.recordFailover({
        at: new Date(NOW + index).toISOString(),
        model: 'model',
        fromConnectionId: 'a',
        fromLabel: 'A',
        toConnectionId: 'b',
        toLabel: 'B',
        kind: 'rate_limit',
      });
      ids.push(event.id);
    }
    const events = state.listFailoverEvents();
    expect(events).toHaveLength(100);
    expect(events[0]?.at).toBe(new Date(NOW + 104).toISOString());
    expect(events[99]?.at).toBe(new Date(NOW + 5).toISOString());
    expect(new Set(events.map((event) => event.id)).size).toBe(100);
    expect(ids[0]).not.toBe(events[0]?.id);
    expect(events[0]?.id).toBe(ids[104]);
    expect(events[99]?.id).toBe(ids[5]);
  });
});
