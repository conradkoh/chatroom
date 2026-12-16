import { z } from 'zod';

import {
  appErrorSchema,
  checkAIGatewayConnectionKeyResultSchema,
  connectionStatusViewSchema,
  connectionViewSchema,
  deleteConnectionResultSchema,
  failoverEventViewSchema,
  fieldValidationDetailsSchema,
  gatewaySnapshotSchema,
  gatewayStatusViewSchema,
  keyCheckPushPayloadSchema,
  keyRotationPushPayloadSchema,
  modelsResultSchema,
  precedenceApplyResultSchema,
  precedenceSetResultSchema,
  trafficPushPayloadSchema,
} from './schemas';
import type {
  AIGatewayEventHandlers,
  AIGatewayModelsAck,
  AIGatewaySnapshotAck,
  ConnectionAck,
  ConnectionStatusView,
  CreateConnectionInput,
  DeleteConnectionAck,
  DeleteConnectionInput,
  FailoverEventView,
  FieldValidationDetails,
  GatewayStatusView,
  KeyCheckPushPayload,
  KeyRotationPushPayload,
  KeyCheckEntryView,
  PrecedenceApplyAck,
  PrecedenceApplyInput,
  PrecedenceSetAck,
  PrecedenceSetInput,
  RenameConnectionInput,
  ReplaceConnectionKeyInput,
  SetConnectionEnabledInput,
  TrafficPushPayload,
} from './schemas';

import type { AppError, SocketAck, SocketAckFailure } from '@/api/types';
import { emitWithAck, subscribeEvent } from '@/lib/socket';

const unexpectedResponseMessage = 'Unexpected response from AI Gateway.';
const emptyEventSchema = z.object({});

export function toSocketFailure(error: unknown): SocketAckFailure {
  return {
    ok: false,
    error: {
      code: 'internal_error',
      message: error instanceof Error ? error.message : 'Request failed',
    },
  };
}

function invalidResponse<T>(): SocketAck<T> {
  return {
    ok: false,
    error: { code: 'internal_error', message: unexpectedResponseMessage },
  };
}

function parseAck<T>(raw: unknown, dataSchema: z.ZodType<T>): SocketAck<T> {
  const result = z
    .union([
      z.object({ ok: z.literal(true), data: dataSchema }),
      z.object({ ok: z.literal(false), error: appErrorSchema }),
    ])
    .safeParse(raw);
  if (!result.success) return invalidResponse<T>();
  if (result.data.ok) return { ok: true, data: result.data.data };
  const error: AppError = {
    code: result.data.error.code,
    message: result.data.error.message,
    details: result.data.error.details,
  };
  return { ok: false, error };
}

async function emitParsed<T>(
  event: string,
  payload: unknown,
  dataSchema: z.ZodType<T>
): Promise<SocketAck<T>> {
  let raw: unknown;
  try {
    raw = await emitWithAck<unknown>(event, payload);
  } catch (error) {
    return toSocketFailure(error);
  }
  return parseAck(raw, dataSchema);
}

function subscribeParsed<T>(
  event: string,
  schema: z.ZodType<T>,
  listener: (data: T) => void
): () => void {
  return subscribeEvent<unknown>(event, (raw) => {
    const result = schema.safeParse(raw);
    if (result.success) listener(result.data);
  });
}

export async function fetchAIGatewaySnapshot(): Promise<AIGatewaySnapshotAck> {
  return emitParsed('aiGateway.snapshot', {}, gatewaySnapshotSchema);
}

export async function fetchAIGatewayModels(): Promise<AIGatewayModelsAck> {
  return emitParsed('aiGateway.models.list', {}, modelsResultSchema);
}

export async function createAIGatewayConnection(
  input: CreateConnectionInput
): Promise<ConnectionAck> {
  return emitParsed('aiGateway.connection.create', input, connectionViewSchema);
}

export async function renameAIGatewayConnection(
  input: RenameConnectionInput
): Promise<ConnectionAck> {
  return emitParsed('aiGateway.connection.rename', input, connectionViewSchema);
}

export async function replaceAIGatewayConnectionKey(
  input: ReplaceConnectionKeyInput
): Promise<ConnectionAck> {
  return emitParsed('aiGateway.connection.replaceKey', input, connectionViewSchema);
}

export async function setAIGatewayConnectionEnabled(
  input: SetConnectionEnabledInput
): Promise<ConnectionAck> {
  return emitParsed('aiGateway.connection.setEnabled', input, connectionViewSchema);
}

export async function deleteAIGatewayConnection(
  input: DeleteConnectionInput
): Promise<DeleteConnectionAck> {
  return emitParsed('aiGateway.connection.delete', input, deleteConnectionResultSchema);
}

export async function checkAIGatewayConnectionKey(input: {
  id: string;
}): Promise<SocketAck<KeyCheckEntryView | null>> {
  return emitParsed(
    'aiGateway.connection.checkKey',
    input,
    checkAIGatewayConnectionKeyResultSchema
  );
}

export async function setAIGatewayPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetAck> {
  return emitParsed('aiGateway.precedence.set', input, precedenceSetResultSchema);
}

export async function applyAIGatewayPrecedence(
  input: PrecedenceApplyInput
): Promise<PrecedenceApplyAck> {
  return emitParsed('aiGateway.precedence.apply', input, precedenceApplyResultSchema);
}

export function readFieldError(details: unknown): FieldValidationDetails | null {
  const result = fieldValidationDetailsSchema.safeParse(details);
  return result.success ? result.data : null;
}

export function subscribeAIGatewayEvents(handlers: AIGatewayEventHandlers): () => void {
  const unsubscribes = [
    subscribeParsed<GatewayStatusView>(
      'aiGateway.gatewayStatus',
      gatewayStatusViewSchema,
      (view) => {
        handlers.onGatewayStatus?.(view);
      }
    ),
    subscribeParsed<ConnectionStatusView>(
      'aiGateway.connectionStatus',
      connectionStatusViewSchema,
      (view) => {
        handlers.onConnectionStatus?.(view);
      }
    ),
    subscribeParsed('aiGateway.configChanged', emptyEventSchema, () => {
      handlers.onConfigChanged?.();
    }),
    subscribeParsed<FailoverEventView>('aiGateway.failover', failoverEventViewSchema, (event) => {
      handlers.onFailover?.(event);
    }),
    subscribeParsed<TrafficPushPayload>(
      'aiGateway.traffic',
      trafficPushPayloadSchema,
      (payload) => {
        handlers.onTraffic?.(payload);
      }
    ),
    subscribeParsed<KeyRotationPushPayload>(
      'aiGateway.keyRotation',
      keyRotationPushPayloadSchema,
      (payload) => {
        handlers.onKeyRotation?.(payload);
      }
    ),
    subscribeParsed<KeyCheckPushPayload>(
      'aiGateway.keyCheck',
      keyCheckPushPayloadSchema,
      (payload) => {
        handlers.onKeyCheck?.(payload);
      }
    ),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
