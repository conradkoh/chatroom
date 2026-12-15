import { randomUUID } from 'node:crypto';

import type {
  ConnectionStatusView,
  ConnectionView,
  FailoverEventView,
  FailureKind,
  StoredConfig,
  StoredConnection,
} from '../types.js';

interface FailureRecord {
  kind: FailureKind;
  reason: string;
  atMs: number;
  cooldownUntilMs?: number;
}

const MAX_FAILOVER_EVENTS = 100;

/**
 * Volatile routing state for one daemon run: session pins, connection health,
 * cooldowns, and a bounded failover event ring. Not persisted.
 */
export class AiGatewayRoutingState {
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

  setPin(model: string, sessionKey: string | undefined, connectionId: string): void {
    if (!sessionKey) return;
    let bySession = this.pins.get(model);
    if (!bySession) {
      bySession = new Map();
      this.pins.set(model, bySession);
    }
    bySession.set(sessionKey, connectionId);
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

  getStatus(connectionId: string, now: number, _view: ConnectionView): ConnectionStatusView {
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

  recordFailure(
    connectionId: string,
    kind: FailureKind,
    reason: string,
    now: number,
    cooldownUntil?: number
  ): void {
    const cooldownUntilMs =
      cooldownUntil !== undefined && cooldownUntil > now ? cooldownUntil : undefined;
    this.failures.set(connectionId, {
      kind,
      reason,
      atMs: now,
      ...(cooldownUntilMs !== undefined ? { cooldownUntilMs } : {}),
    });
  }

  recordSuccess(connectionId: string): void {
    this.failures.delete(connectionId);
  }

  recordFailover(event: Omit<FailoverEventView, 'id'>): FailoverEventView {
    const recorded: FailoverEventView = { ...event, id: randomUUID() };
    this.failoverEvents.push(recorded);
    if (this.failoverEvents.length > MAX_FAILOVER_EVENTS) {
      this.failoverEvents.splice(0, this.failoverEvents.length - MAX_FAILOVER_EVENTS);
    }
    return { ...recorded };
  }

  listFailoverEvents(): FailoverEventView[] {
    return this.failoverEvents.map((event) => ({ ...event }));
  }

  getCandidates(
    model: string,
    sessionKey: string | undefined,
    config: StoredConfig,
    now: number
  ): { pinned?: string; eligible: StoredConnection[]; cooling: StoredConnection[] } {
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
      const failure = this.failures.get(connection.id);
      if (failure?.cooldownUntilMs !== undefined && failure.cooldownUntilMs > now) {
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
