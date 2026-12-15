import { z } from 'zod';

import type { SocketAck } from '@/api/types';

/**
 * Client-side schemas for the AI Gateway socket contract.
 * These mirror the daemon view types without importing server code.
 */

export const failureKindSchema = z.enum(['rate_limit', 'quota', 'auth', 'overload', 'network']);
export const connectionHealthSchema = z.enum(['ready', 'cooling_down', 'error']);
export const fieldNameSchema = z.enum(['label', 'apiKey', 'connectionIds']);

export const fieldValidationDetailsSchema = z.object({
  field: fieldNameSchema,
  message: z.string(),
});

export const appErrorSchema = z.object({
  code: z.enum(['validation_error', 'not_found', 'internal_error', 'unauthorized']),
  message: z.string(),
  details: z.unknown().optional(),
});

export const connectionViewSchema = z.object({
  id: z.string(),
  label: z.string(),
  maskedKey: z.string(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const connectionStatusViewSchema = z.object({
  connectionId: z.string(),
  health: connectionHealthSchema,
  lastFailureKind: failureKindSchema.optional(),
  lastFailureReason: z.string().optional(),
  lastFailureAt: z.string().optional(),
  cooldownUntil: z.string().optional(),
});

export const gatewayStatusViewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready'), port: z.number() }),
  z.object({ state: z.literal('error'), message: z.string() }),
  z.object({ state: z.literal('stopped') }),
]);

export const modelRoutingViewSchema = z.object({
  baseModel: z.string(),
  model: z.string(),
  variants: z.array(z.string()),
  connectionIds: z.array(z.string()),
});

export const failoverEventViewSchema = z.object({
  id: z.string(),
  at: z.string(),
  model: z.string(),
  sessionKey: z.string().optional(),
  fromConnectionId: z.string(),
  fromLabel: z.string(),
  toConnectionId: z.string(),
  toLabel: z.string(),
  kind: failureKindSchema,
});

export const trafficOutcomeSchema = z.enum([
  'success',
  'failover_success',
  'all_failed',
  'unconfigured',
  'client_error',
  'aborted',
]);

export const trafficAttemptViewSchema = z.object({
  connectionId: z.string(),
  label: z.string(),
  kind: failureKindSchema.optional(),
  status: z.number().optional(),
});

export const trafficEntryViewSchema = z.object({
  id: z.string(),
  at: z.string(),
  model: z.string(),
  sessionKey: z.string().optional(),
  outcome: trafficOutcomeSchema,
  attempts: z.array(trafficAttemptViewSchema),
  failureKind: failureKindSchema.optional(),
  httpStatus: z.number().optional(),
  latencyMs: z.number(),
});

export const trafficSummaryViewSchema = z.object({
  total: z.number(),
  firstAttemptSuccess: z.number(),
  failoverSuccess: z.number(),
  failed: z.number(),
});

export const trafficViewSchema = z.object({
  summary: trafficSummaryViewSchema,
  recent: z.array(trafficEntryViewSchema),
});

export const trafficPushPayloadSchema = z.object({
  summary: trafficSummaryViewSchema,
  entry: trafficEntryViewSchema,
});

export const gatewaySnapshotSchema = z.object({
  gateway: gatewayStatusViewSchema,
  enabled: z.boolean(),
  connections: z.array(connectionViewSchema),
  statuses: z.array(connectionStatusViewSchema),
  failoverEvents: z.array(failoverEventViewSchema),
  traffic: trafficViewSchema,
});

export const modelsResultSchema = z.object({
  models: z.array(modelRoutingViewSchema),
  warning: z.string().optional(),
});

export const precedenceSetResultSchema = z.object({
  model: z.string(),
  connectionIds: z.array(z.string()),
});

export const deleteConnectionResultSchema = z.object({ deleted: z.literal(true) });

export type FailureKind = z.infer<typeof failureKindSchema>;
export type ConnectionHealth = z.infer<typeof connectionHealthSchema>;
export type FieldName = z.infer<typeof fieldNameSchema>;
export type FieldValidationDetails = z.infer<typeof fieldValidationDetailsSchema>;
export type ConnectionView = z.infer<typeof connectionViewSchema>;
export type ConnectionStatusView = z.infer<typeof connectionStatusViewSchema>;
export type GatewayStatusView = z.infer<typeof gatewayStatusViewSchema>;
export type ModelRoutingView = z.infer<typeof modelRoutingViewSchema>;
export type FailoverEventView = z.infer<typeof failoverEventViewSchema>;
export type TrafficOutcome = z.infer<typeof trafficOutcomeSchema>;
export type TrafficAttemptView = z.infer<typeof trafficAttemptViewSchema>;
export type TrafficEntryView = z.infer<typeof trafficEntryViewSchema>;
export type TrafficSummaryView = z.infer<typeof trafficSummaryViewSchema>;
export type TrafficView = z.infer<typeof trafficViewSchema>;
export type TrafficPushPayload = z.infer<typeof trafficPushPayloadSchema>;
export type GatewaySnapshot = z.infer<typeof gatewaySnapshotSchema>;
export type ModelsResult = z.infer<typeof modelsResultSchema>;
export type PrecedenceSetResult = z.infer<typeof precedenceSetResultSchema>;
export type DeleteConnectionResult = z.infer<typeof deleteConnectionResultSchema>;

export type PrecedenceSetInput = { model: string; connectionIds: string[] };
export type CreateConnectionInput = { label: string; apiKey: string };
export type RenameConnectionInput = { id: string; label: string };
export type ReplaceConnectionKeyInput = { id: string; apiKey: string };
export type SetConnectionEnabledInput = { id: string; enabled: boolean };
export type DeleteConnectionInput = { id: string };

export type AIGatewaySnapshotAck = SocketAck<GatewaySnapshot>;
export type AIGatewayModelsAck = SocketAck<ModelsResult>;
export type ConnectionAck = SocketAck<ConnectionView>;
export type DeleteConnectionAck = SocketAck<DeleteConnectionResult>;
export type PrecedenceSetAck = SocketAck<PrecedenceSetResult>;

export type AIGatewayEventHandlers = {
  onGatewayStatus?: (view: GatewayStatusView) => void;
  onConnectionStatus?: (view: ConnectionStatusView) => void;
  onConfigChanged?: () => void;
  onFailover?: (event: FailoverEventView) => void;
  onTraffic?: (data: TrafficPushPayload) => void;
};
