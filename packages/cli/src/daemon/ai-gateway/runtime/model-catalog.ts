import { decodeModelVariant } from '@workspace/backend/src/domain/entities/harness/model-variant.js';

import {
  expandOpencodeModelVariants,
  gatewayBaseModelId,
  isGatewayChatModel,
} from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';

export interface ModelGroup {
  baseModel: string;
  model: string;
  variants: string[];
}

function toGatewayModelId(baseModel: string): string {
  return `${GATEWAY_PROVIDER_ID}/${baseModel}`;
}

export function toPrecedenceModelId(model: string): string {
  let value = model.trim();
  const prefix = `${GATEWAY_PROVIDER_ID}/`;
  if (value.toLowerCase().startsWith(prefix)) {
    value = value.slice(prefix.length);
  }
  try {
    value = decodeModelVariant(value).model;
  } catch {
    const bracket = value.indexOf('[');
    if (bracket !== -1) value = value.slice(0, bracket);
  }
  return value.trim();
}

function groupFor(groups: Map<string, ModelGroup>, baseModel: string): ModelGroup {
  const existing = groups.get(baseModel);
  if (existing) return existing;
  const group: ModelGroup = { baseModel, model: toGatewayModelId(baseModel), variants: [] };
  groups.set(baseModel, group);
  return group;
}

function addVariantIds(group: ModelGroup, model: OpencodeProviderModel): void {
  for (const variantId of expandOpencodeModelVariants(group.baseModel, model.variants)) {
    const prefixed = `${GATEWAY_PROVIDER_ID}/${variantId}`;
    if (!group.variants.includes(prefixed)) group.variants.push(prefixed);
  }
}

/** Group raw opencode-go definitions by base model id and expose gateway-prefixed variants. */
export function groupOpencodeGoModels(models: readonly OpencodeProviderModel[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const rawModel of models) {
    if (!isGatewayChatModel(rawModel)) continue;
    const baseModel = gatewayBaseModelId(rawModel);
    if (!baseModel) continue;
    addVariantIds(groupFor(groups, baseModel), rawModel);
  }
  return [...groups.values()];
}
