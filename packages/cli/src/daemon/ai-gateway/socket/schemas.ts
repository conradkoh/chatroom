import { z } from 'zod';

import {
  connectionCreateSchema,
  connectionDeleteSchema,
  connectionRenameSchema,
  connectionReplaceKeySchema,
  connectionSetEnabledSchema,
  precedenceApplySchema,
  precedenceSetSchema,
} from '../config/schema.js';

const emptyInputSchema = z.object({}).strict();

export const aiGatewaySnapshotInputSchema: z.ZodType<Record<string, never>> = emptyInputSchema;

export const aiGatewayModelsListInputSchema: z.ZodType<Record<string, never>> = emptyInputSchema;

export const aiGatewayUsageGetInputSchema: z.ZodType<Record<string, never>> = emptyInputSchema;

export const connectionCheckKeySchema = z.object({ id: z.string() });

export {
  connectionCreateSchema,
  connectionDeleteSchema,
  connectionRenameSchema,
  connectionReplaceKeySchema,
  connectionSetEnabledSchema,
  precedenceApplySchema,
  precedenceSetSchema,
};
