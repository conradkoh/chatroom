import { z } from 'zod';

import { AiGatewayError } from '../types.js';
import type { StoredConfig, StoredConnection } from '../types.js';

const storedConnectionSchema: z.ZodType<StoredConnection> = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  apiKey: z.string().min(1),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const storedConfigSchema: z.ZodType<StoredConfig> = z.object({
  version: z.literal(1),
  connections: z.array(storedConnectionSchema),
  precedence: z.record(z.string(), z.array(z.string())),
});

export const connectionCreateSchema: z.ZodType<{ label: string; apiKey: string }> = z.object({
  label: z.string(),
  apiKey: z.string(),
});

export const connectionRenameSchema: z.ZodType<{ id: string; label: string }> = z.object({
  id: z.string(),
  label: z.string(),
});

export const connectionReplaceKeySchema: z.ZodType<{ id: string; apiKey: string }> = z.object({
  id: z.string(),
  apiKey: z.string(),
});

export const connectionSetEnabledSchema: z.ZodType<{ id: string; enabled: boolean }> = z.object({
  id: z.string(),
  enabled: z.boolean(),
});

export const connectionDeleteSchema: z.ZodType<{ id: string }> = z.object({
  id: z.string(),
});

export const precedenceSetSchema: z.ZodType<{ model: string; connectionIds: string[] }> = z.object({
  model: z.string(),
  connectionIds: z.array(z.string()),
});

export type FieldName = 'label' | 'apiKey' | 'connectionIds';

function fieldValidationError(field: FieldName, message: string): AiGatewayError {
  return new AiGatewayError('validation_error', message, { field, message });
}

/** Mask a key preview with a fixed prefix and at most the last four characters. */
export function maskApiKey(apiKey: string): string {
  if (apiKey.length >= 8) return `••••${apiKey.slice(-4)}`;
  return '••••';
}

export function assertValidLabel(
  label: string,
  existing: StoredConnection[],
  exceptId?: string
): string {
  const trimmed = label.trim();
  if (!trimmed) {
    throw fieldValidationError('label', 'Label is required');
  }
  const lower = trimmed.toLowerCase();
  const duplicate = existing.some(
    (connection) => connection.id !== exceptId && connection.label.trim().toLowerCase() === lower
  );
  if (duplicate) {
    throw fieldValidationError('label', 'Label already exists');
  }
  return trimmed;
}

export function assertValidApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw fieldValidationError('apiKey', 'API key is required');
  }
  return trimmed;
}

export function assertValidPrecedenceConnections(
  connectionIds: string[],
  existing: StoredConnection[]
): string[] {
  const seen = new Set<string>();
  for (const id of connectionIds) {
    if (!id) {
      throw fieldValidationError('connectionIds', 'Connection ID is required');
    }
    if (seen.has(id)) {
      throw fieldValidationError('connectionIds', 'Connection IDs must be unique');
    }
    seen.add(id);
  }
  const existingIds = new Set(existing.map((connection) => connection.id));
  for (const id of connectionIds) {
    if (!existingIds.has(id)) {
      throw fieldValidationError('connectionIds', 'One or more connections were not found');
    }
  }
  return [...connectionIds];
}
