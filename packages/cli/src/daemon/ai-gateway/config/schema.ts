import { z } from 'zod';

import { AIGatewayError } from '../errors.js';
import type { FieldName } from '../types.js';

const nonBlankString = (message: string) =>
  z.string().refine((value) => value.trim().length > 0, message);

const storedConnectionSchema = z.object({
  id: z.string().min(1),
  label: nonBlankString('Label is required'),
  apiKey: nonBlankString('API key is required'),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const storedConfigSchema = z
  .object({
    version: z.literal(1),
    connections: z.array(storedConnectionSchema),
    precedence: z.record(z.string(), z.array(z.string())),
  })
  .superRefine((config, ctx) => {
    const ids = new Set<string>();
    const labels = new Set<string>();
    config.connections.forEach((connection, index) => {
      if (ids.has(connection.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['connections', index, 'id'],
          message: 'Connection IDs must be unique',
        });
      }
      ids.add(connection.id);

      const label = connection.label.trim().toLowerCase();
      if (labels.has(label)) {
        ctx.addIssue({
          code: 'custom',
          path: ['connections', index, 'label'],
          message: 'Connection labels must be unique',
        });
      }
      labels.add(label);
    });

    for (const [model, connectionIds] of Object.entries(config.precedence)) {
      const seen = new Set<string>();
      connectionIds.forEach((connectionId, index) => {
        if (!ids.has(connectionId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['precedence', model, index],
            message: 'Unknown connection ID',
          });
        } else if (seen.has(connectionId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['precedence', model, index],
            message: 'Connection IDs must be unique',
          });
        }
        seen.add(connectionId);
      });
    }
  });

export type StoredConnection = z.infer<typeof storedConnectionSchema>;
export type StoredConfig = z.infer<typeof storedConfigSchema>;

export const connectionCreateSchema = z.object({
  label: z.string(),
  apiKey: z.string(),
});

export const connectionRenameSchema = z.object({
  id: z.string(),
  label: z.string(),
});

export const connectionReplaceKeySchema = z.object({
  id: z.string(),
  apiKey: z.string(),
});

export const connectionSetEnabledSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
});

export const connectionDeleteSchema = z.object({
  id: z.string(),
});

export const precedenceSetSchema = z.object({
  model: z.string(),
  connectionIds: z.array(z.string()),
});

export const precedenceApplySchema = z.object({
  sourceBaseModel: z.string(),
  sourceConnectionIds: z.array(z.string()),
  targetBaseModels: z.array(z.string()),
});

export type ConnectionCreateInput = z.infer<typeof connectionCreateSchema>;
export type ConnectionRenameInput = z.infer<typeof connectionRenameSchema>;
export type ConnectionReplaceKeyInput = z.infer<typeof connectionReplaceKeySchema>;
export type ConnectionSetEnabledInput = z.infer<typeof connectionSetEnabledSchema>;
export type ConnectionDeleteInput = z.infer<typeof connectionDeleteSchema>;
export type PrecedenceSetInput = z.infer<typeof precedenceSetSchema>;
export type PrecedenceApplyInput = z.infer<typeof precedenceApplySchema>;

function fieldValidationError(field: FieldName, message: string): AIGatewayError {
  return new AIGatewayError('validation_error', message, { field, message });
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
