import type { SocketAck } from '@/api/types';

export type FailureKind = 'rate_limit' | 'quota' | 'auth' | 'overload' | 'network';
export type ConnectionHealth = 'ready' | 'cooling_down' | 'error';
export type FieldName = 'label' | 'apiKey' | 'connectionIds';

export type FieldValidationDetails = { field: FieldName; message: string };

export type ConnectionView = {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ConnectionStatusView = {
  connectionId: string;
  health: ConnectionHealth;
  lastFailureKind?: FailureKind;
  lastFailureReason?: string;
  lastFailureAt?: string;
  cooldownUntil?: string;
};

export type GatewayStatusView =
  { state: 'ready'; port: number } | { state: 'error'; message: string } | { state: 'stopped' };

export type ModelRoutingView = {
  model: string;
  variants: string[];
  connectionIds: string[];
};

export type FailoverEventView = {
  id: string;
  at: string;
  model: string;
  sessionKey?: string;
  fromConnectionId: string;
  fromLabel: string;
  toConnectionId: string;
  toLabel: string;
  kind: FailureKind;
};

export type GatewaySnapshot = {
  gateway: GatewayStatusView;
  connections: ConnectionView[];
  statuses: ConnectionStatusView[];
  failoverEvents: FailoverEventView[];
};

export type ModelsResult = { models: ModelRoutingView[]; warning?: string };
export type PrecedenceSetInput = { model: string; connectionIds: string[] };
export type PrecedenceSetResult = { model: string; connectionIds: string[] };
export type DeleteConnectionResult = { deleted: true };
export type CreateConnectionInput = { label: string; apiKey: string };
export type RenameConnectionInput = { id: string; label: string };
export type ReplaceConnectionKeyInput = { id: string; apiKey: string };
export type SetConnectionEnabledInput = { id: string; enabled: boolean };
export type DeleteConnectionInput = { id: string };

export type AiGatewaySnapshotAck = SocketAck<GatewaySnapshot>;
export type AiGatewayModelsAck = SocketAck<ModelsResult>;
export type ConnectionAck = SocketAck<ConnectionView>;
export type DeleteConnectionAck = SocketAck<DeleteConnectionResult>;
export type PrecedenceSetAck = SocketAck<PrecedenceSetResult>;

export type AiGatewayEventHandlers = {
  onGatewayStatus?: (view: GatewayStatusView) => void;
  onConnectionStatus?: (view: ConnectionStatusView) => void;
  onConfigChanged?: () => void;
  onFailover?: (event: FailoverEventView) => void;
};
