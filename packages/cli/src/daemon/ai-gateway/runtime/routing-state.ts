import { randomUUID } from 'node:crypto';

import type { StoredConfig, StoredConnection } from '../config/schema.js';
import type { ConnectionStatusView, FailoverEventView, FailureKind } from '../types.js';

interface FailureRecord {
  kind: FailureKind;
  reason: string;
  atMs: number;
  cooldownUntilMs?: number;
}

export interface RoutingCandidates {
  pinned?: string;
  eligible: StoredConnection[];
  cooling: StoredConnection[];
}

const MAX_FAILOVER_EVENTS = 100;
const MAX_SESSION_PINS_PER_MODEL = 1000;

const CONNECTION_STATUS_FIELDS = [
  'connectionId',
  'health',
  'lastFailureKind',
  'lastFailureReason',
  'lastFailureAt',
  'cooldownUntil',
] as const;

/** Compare two connection status views field by field. */
export function connectionStatusEquals(
  before: ConnectionStatusView,
  after: ConnectionStatusView
): boolean {
  return CONNECTION_STATUS_FIELDS.every((field) => before[field] === after[field]);
}

/**
 * Volatile routing state for one daemon run: session pins, connection health,
 * cooldowns, and a bounded failover event ring. Not persisted.
 */
export class AIGatewayRoutingState {
  private readonly pins = new Map<string, Map<string, string>>();
  private readonly failures = new Map<string, FailureRecord>();
  private failoverEvents: FailoverEventView[] = [];

  reset(): void {
    this.pins.clear();
    this.failures.clear();
    this.failoverEvents = [];
  }

  getPinnedConnection(model: string, sessionKey: string | undefined): string | undefined {
    if (!sessionKey) return undefined;
    return this.pins.get(model)?.get(sessionKey);
  }

  // fallow-ignore-next-line unused-class-member
  setPin(model: string, sessionKey: string | undefined, connectionId: string): void {
    if (!sessionKey) return;
    let bySession = this.pins.get(model);
    if (!bySession) {
      bySession = new Map();
      this.pins.set(model, bySession);
    }
    // Refresh insertion order so the cap evicts the least recently used session.
    bySession.delete(sessionKey);
    bySession.set(sessionKey, connectionId);
    this.evictOldestPin(bySession);
  }

  private evictOldestPin(bySession: Map<string, string>): void {
    if (bySession.size <= MAX_SESSION_PINS_PER_MODEL) return;
    const oldest = bySession.keys().next().value;
    if (oldest !== undefined) bySession.delete(oldest);
  }

  invalidateConnection(connectionId: string): void {
    for (const [model, bySession] of this.pins) {
      for (const [sessionKey, pinned] of bySession) {
        if (pinned === connectionId) bySession.delete(sessionKey);
      }
      if (bySession.size === 0) this.pins.delete(model);
    }
  }

  invalidateModelPin(model: string, connectionId: string): void {
    const bySession = this.pins.get(model);
    if (!bySession) return;
    for (const [sessionKey, pinned] of bySession) {
      if (pinned === connectionId) bySession.delete(sessionKey);
    }
    if (bySession.size === 0) this.pins.delete(model);
  }

  clearConnectionFailure(connectionId: string): void {
    this.failures.delete(connectionId);
  }

  forgetConnection(connectionId: string): void {
    this.failures.delete(connectionId);
    this.invalidateConnection(connectionId);
  }

  getStatus(connectionId: string, now: number): ConnectionStatusView {
    const failure = this.failures.get(connectionId);
    if (!failure) return { connectionId, health: 'ready' };

    const status: ConnectionStatusView = {
      connectionId,
      health: 'error',
      lastFailureKind: failure.kind,
      lastFailureReason: failure.reason,
      lastFailureAt: new Date(failure.atMs).toISOString(),
    };
    if (failure.cooldownUntilMs !== undefined) {
      if (failure.cooldownUntilMs > now) {
        return {
          ...status,
          health: 'cooling_down',
          cooldownUntil: new Date(failure.cooldownUntilMs).toISOString(),
        };
      }
      return { ...status, health: 'ready' };
    }
    return status;
  }

  // fallow-ignore-next-line unused-class-member
  recordFailure(
    connectionId: string,
    kind: FailureKind,
    reason: string,
    now: number,
    cooldownUntil?: number
  ): void {
    const existing = this.failures.get(connectionId)?.cooldownUntilMs;
    const futureCooldowns = [existing, cooldownUntil].filter(
      (value): value is number => value !== undefined && value > now
    );
    const cooldownUntilMs = futureCooldowns.length > 0 ? Math.max(...futureCooldowns) : undefined;
    this.failures.set(connectionId, {
      kind,
      reason,
      atMs: now,
      ...(cooldownUntilMs !== undefined ? { cooldownUntilMs } : {}),
    });
  }

  // fallow-ignore-next-line unused-class-member
  recordSuccess(connectionId: string): void {
    this.failures.delete(connectionId);
  }

  // fallow-ignore-next-line unused-class-member
  recordFailover(event: Omit<FailoverEventView, 'id'>): FailoverEventView {
    const recorded: FailoverEventView = { ...event, id: randomUUID() };
    this.failoverEvents.push(recorded);
    if (this.failoverEvents.length > MAX_FAILOVER_EVENTS) {
      this.failoverEvents.splice(0, this.failoverEvents.length - MAX_FAILOVER_EVENTS);
    }
    return { ...recorded };
  }

  listFailoverEvents(): FailoverEventView[] {
    return this.failoverEvents.map((event) => ({ ...event })).reverse();
  }

  private isCooling(connectionId: string, now: number): boolean {
    const failure = this.failures.get(connectionId);
    return failure?.cooldownUntilMs !== undefined && failure.cooldownUntilMs > now;
  }

  // fallow-ignore-next-line unused-class-member
  getCandidates(
    model: string,
    sessionKey: string | undefined,
    config: StoredConfig,
    now: number
  ): RoutingCandidates {
    const byId = new Map(config.connections.map((connection) => [connection.id, connection]));
    const seen = new Set<string>();
    const enabled: StoredConnection[] = [];
    for (const id of config.precedence[model] ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const connection = byId.get(id);
      if (connection?.enabled) enabled.push(connection);
    }

    const rawPin = this.getPinnedConnection(model, sessionKey);
    const pinnedConnection = rawPin
      ? enabled.find((connection) => connection.id === rawPin)
      : undefined;
    const pinned = pinnedConnection?.id;
    const ordered = pinnedConnection
      ? [pinnedConnection, ...enabled.filter((connection) => connection.id !== pinnedConnection.id)]
      : enabled;

    const eligible: StoredConnection[] = [];
    const cooling: StoredConnection[] = [];
    for (const connection of ordered) {
      if (this.isCooling(connection.id, now)) {
        cooling.push(connection);
      } else {
        eligible.push(connection);
      }
    }
    return {
      ...(pinned ? { pinned } : {}),
      eligible,
      cooling,
    };
  }
}
