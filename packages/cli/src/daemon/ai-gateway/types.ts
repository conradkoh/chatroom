/**
 * Shared view types for the local AI Gateway slice.
 *
 * Stored keys live only in `StoredConnection` (derived from the config schema) and in the
 * config file. Views and snapshots expose masked keys only.
 */

export {
  GATEWAY_PROVIDER_ID,
  GATEWAY_TOKEN_HEADER,
} from '../infrastructure/local/harness/gateway-routing/constants.js';
export type { HarnessGatewayRouting } from '../infrastructure/local/harness/gateway-routing/constants.js';

export type FailureKind = 'rate_limit' | 'quota' | 'auth' | 'overload' | 'network';
export type ConnectionHealth = 'ready' | 'cooling_down' | 'error';
export type FieldName = 'label' | 'apiKey' | 'connectionIds';

export interface FieldValidationDetails {
  field: FieldName;
  message: string;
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
  baseModel: string;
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

export type TrafficOutcome =
  'success' | 'failover_success' | 'all_failed' | 'unconfigured' | 'client_error' | 'aborted';

export interface TrafficAttemptView {
  connectionId: string;
  label: string;
  kind?: FailureKind;
  status?: number;
}

export interface TrafficEntryView {
  id: string;
  at: string;
  model: string;
  sessionKey?: string;
  outcome: TrafficOutcome;
  attempts: TrafficAttemptView[];
  failureKind?: FailureKind;
  httpStatus?: number;
  latencyMs: number;
}

export interface TrafficSummaryView {
  total: number;
  firstAttemptSuccess: number;
  failoverSuccess: number;
  failed: number;
}

export interface TrafficView {
  summary: TrafficSummaryView;
  recent: TrafficEntryView[];
}

export type KeyRotationFailureKind = 'rate_limit' | 'quota';
export type KeyRotationOutcome = 'success' | 'failure' | 'no_next';

export interface KeyRotationEventView {
  id: string;
  at: string;
  model: string;
  sessionKey?: string;
  connectionId: string;
  connectionLabel: string;
  failureKind: KeyRotationFailureKind;
  retryTargetConnectionId?: string;
  retryTargetLabel?: string;
  outcome: KeyRotationOutcome;
}

export interface KeyRotationView {
  total: number;
  recent: KeyRotationEventView[];
}

export type KeyCheckStatus = 'checking' | 'valid' | 'invalid' | 'rate_limited' | 'could_not_verify';

export interface KeyCheckEntryView {
  connectionId: string;
  status: KeyCheckStatus;
  startedAt: string;
  checkedAt?: string;
  httpStatus?: number;
  reason?: string;
}

export interface GatewaySnapshot {
  gateway: GatewayStatusView;
  enabled: boolean;
  connections: ConnectionView[];
  statuses: ConnectionStatusView[];
  failoverEvents: FailoverEventView[];
  traffic: TrafficView;
  keyRotations: KeyRotationView;
  keyChecks: KeyCheckEntryView[];
}

export interface ModelListResult {
  models: ModelRoutingView[];
  warning?: string;
}

export interface PrecedenceSetResult {
  model: string;
  connectionIds: string[];
}

export interface PrecedenceApplyResult {
  sourceBaseModel: string;
  updatedBaseModels: string[];
}

export interface DeleteConnectionResult {
  deleted: true;
}

export type AIGatewayPushEvent =
  | { name: 'aiGateway.gatewayStatus'; data: GatewayStatusView }
  | { name: 'aiGateway.connectionStatus'; data: ConnectionStatusView }
  | { name: 'aiGateway.configChanged'; data: Record<string, never> }
  | { name: 'aiGateway.failover'; data: FailoverEventView }
  | {
      name: 'aiGateway.traffic';
      data: { summary: TrafficSummaryView; entry: TrafficEntryView };
    }
  | {
      name: 'aiGateway.keyRotation';
      data: { total: number; event: KeyRotationEventView };
    }
  | {
      name: 'aiGateway.keyCheck';
      data: { connectionId: string; check: KeyCheckEntryView | null };
    };
