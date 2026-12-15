import type {
  AiGatewayEventHandlers,
  AiGatewayModelsAck,
  AiGatewaySnapshotAck,
  ConnectionAck,
  ConnectionStatusView,
  CreateConnectionInput,
  DeleteConnectionAck,
  DeleteConnectionInput,
  FailoverEventView,
  FieldValidationDetails,
  GatewayStatusView,
  PrecedenceSetAck,
  PrecedenceSetInput,
  RenameConnectionInput,
  ReplaceConnectionKeyInput,
  SetConnectionEnabledInput,
} from './types';

import { emitWithAck, subscribeEvent } from '@/lib/socket';

export async function fetchAiGatewaySnapshot(): Promise<AiGatewaySnapshotAck> {
  return emitWithAck<AiGatewaySnapshotAck>('aiGateway.snapshot', {});
}

export async function fetchAiGatewayModels(): Promise<AiGatewayModelsAck> {
  return emitWithAck<AiGatewayModelsAck>('aiGateway.models.list', {});
}

export async function createAiGatewayConnection(
  input: CreateConnectionInput
): Promise<ConnectionAck> {
  return emitWithAck<ConnectionAck>('aiGateway.connection.create', input);
}

export async function renameAiGatewayConnection(
  input: RenameConnectionInput
): Promise<ConnectionAck> {
  return emitWithAck<ConnectionAck>('aiGateway.connection.rename', input);
}

export async function replaceAiGatewayConnectionKey(
  input: ReplaceConnectionKeyInput
): Promise<ConnectionAck> {
  return emitWithAck<ConnectionAck>('aiGateway.connection.replaceKey', input);
}

export async function setAiGatewayConnectionEnabled(
  input: SetConnectionEnabledInput
): Promise<ConnectionAck> {
  return emitWithAck<ConnectionAck>('aiGateway.connection.setEnabled', input);
}

export async function deleteAiGatewayConnection(
  input: DeleteConnectionInput
): Promise<DeleteConnectionAck> {
  return emitWithAck<DeleteConnectionAck>('aiGateway.connection.delete', input);
}

export async function setAiGatewayPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetAck> {
  return emitWithAck<PrecedenceSetAck>('aiGateway.precedence.set', input);
}

export function readFieldError(details: unknown): FieldValidationDetails | null {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return null;
  const record = details as Record<string, unknown>;
  const field = record.field;
  const message = record.message;
  if (
    (field === 'label' || field === 'apiKey' || field === 'connectionIds') &&
    typeof message === 'string'
  ) {
    return { field, message };
  }
  return null;
}

export function subscribeAiGatewayEvents(handlers: AiGatewayEventHandlers): () => void {
  const unsubscribes = [
    subscribeEvent<GatewayStatusView>('aiGateway.gatewayStatus', (view) => {
      handlers.onGatewayStatus?.(view);
    }),
    subscribeEvent<ConnectionStatusView>('aiGateway.connectionStatus', (view) => {
      handlers.onConnectionStatus?.(view);
    }),
    subscribeEvent<Record<string, never>>('aiGateway.configChanged', () => {
      handlers.onConfigChanged?.();
    }),
    subscribeEvent<FailoverEventView>('aiGateway.failover', (event) => {
      handlers.onFailover?.(event);
    }),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
