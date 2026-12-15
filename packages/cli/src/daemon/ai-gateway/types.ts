/**
 * Shared types for the local AI Gateway slice.
 *
 * Stored keys live only in `StoredConnection` and in the config file. Views and snapshots
 * expose masked keys only.
 */

export type FailureKind = 'rate_limit' | 'quota' | 'auth' | 'overload' | 'network';
export type ConnectionHealth = 'ready' | 'cooling_down' | 'error';

export interface StoredConnection {
  id: string;
  label: string;
  apiKey: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoredConfig {
  version: 1;
  connections: StoredConnection[];
  precedence: Record<string, string[]>;
}

export interface ConnectionView {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionStatusView {
  connectionId: string;
  health: ConnectionHealth;
  lastFailureKind?: FailureKind;
  lastFailureReason?: string;
  lastFailureAt?: string;
  cooldownUntil?: string;
}

export type GatewayStatusView =
  { state: 'ready'; port: number } | { state: 'error'; message: string } | { state: 'stopped' };

export interface ModelRoutingView {
  model: string;
  variants: string[];
  connectionIds: string[];
}

export interface FailoverEventView {
  id: string;
  at: string;
  model: string;
  sessionKey?: string;
  fromConnectionId: string;
  fromLabel: string;
  toConnectionId: string;
  toLabel: string;
  kind: FailureKind;
}

export interface GatewayAttemptView {
  connectionId: string;
  label: string;
  kind: FailureKind;
  status: number | null;
  cooldownUntil?: string;
}

export interface GatewaySnapshot {
  gateway: GatewayStatusView;
  connections: ConnectionView[];
  statuses: ConnectionStatusView[];
  failoverEvents: FailoverEventView[];
}

export interface HarnessGatewayRouting {
  baseUrl: string;
  token: string;
}

export type AiGatewayPushEvent =
  | { name: 'aiGateway.gatewayStatus'; data: GatewayStatusView }
  | { name: 'aiGateway.connectionStatus'; data: ConnectionStatusView }
  | { name: 'aiGateway.configChanged'; data: Record<string, never> }
  | { name: 'aiGateway.failover'; data: FailoverEventView };

/** Error with an AppError-compatible code and optional structured details. */
export class AiGatewayError extends Error {
  readonly code: 'validation_error' | 'not_found' | 'internal_error';
  readonly details?: unknown;

  constructor(
    code: 'validation_error' | 'not_found' | 'internal_error',
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = 'AiGatewayError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
