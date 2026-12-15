import type {
  AiGatewayEventHandlers,
  AiGatewayModelsAck,
  AiGatewaySnapshotAck,
  ConnectionView,
  FailoverEventView,
  GatewayStatusView,
  ConnectionStatusView,
} from './types';

import type { SocketAck } from '@/api/types';
import { emitWithAck, subscribeEvent } from '@/lib/socket';

export async function fetchAiGatewaySnapshot(): Promise<AiGatewaySnapshotAck> {
  return emitWithAck<AiGatewaySnapshotAck>('aiGateway.snapshot', {});
}

export async function fetchAiGatewayModels(): Promise<AiGatewayModelsAck> {
  return emitWithAck<AiGatewayModelsAck>('aiGateway.models.list', {});
}

export async function createAiGatewayConnection(input: {
  label: string;
  apiKey: string;
}): Promise<SocketAck<ConnectionView>> {
  return emitWithAck<SocketAck<ConnectionView>>('aiGateway.connection.create', input);
}

export async function renameAiGatewayConnection(input: {
  id: string;
  label: string;
}): Promise<SocketAck<ConnectionView>> {
  return emitWithAck<SocketAck<ConnectionView>>('aiGateway.connection.rename', input);
}

export async function replaceAiGatewayConnectionKey(input: {
  id: string;
  apiKey: string;
}): Promise<SocketAck<ConnectionView>> {
  return emitWithAck<SocketAck<ConnectionView>>('aiGateway.connection.replaceKey', input);
}

export async function setAiGatewayConnectionEnabled(input: {
  id: string;
  enabled: boolean;
}): Promise<SocketAck<ConnectionView>> {
  return emitWithAck<SocketAck<ConnectionView>>('aiGateway.connection.setEnabled', input);
}

export async function deleteAiGatewayConnection(input: {
  id: string;
}): Promise<SocketAck<{ deleted: true }>> {
  return emitWithAck<SocketAck<{ deleted: true }>>('aiGateway.connection.delete', input);
}

export async function setAiGatewayPrecedence(input: {
  model: string;
  connectionIds: string[];
}): Promise<SocketAck<{ model: string; connectionIds: string[] }>> {
  return emitWithAck<SocketAck<{ model: string; connectionIds: string[] }>>(
    'aiGateway.precedence.set',
    input
  );
}

export type FieldErrorDetails = { field: 'label' | 'apiKey' | 'connectionIds'; message: string };

export function readFieldError(details: unknown): FieldErrorDetails | null {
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
