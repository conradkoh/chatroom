import { decodeModelVariant } from '@workspace/backend/src/domain/entities/harness/model-variant.js';

import { expandOpencodeModelVariants } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';

export { GATEWAY_PROVIDER_ID };

const OPENCODE_GO_PROVIDER_ID = 'opencode-go';

export interface ModelGroup {
  baseModel: string;
  model: string;
  variants: string[];
}

export function toGatewayModelId(baseModel: string): string {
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

/** Group raw opencode-go definitions by base model id and expose gateway-prefixed variants. */
export function groupOpencodeGoModels(models: readonly OpencodeProviderModel[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const rawModel of models) {
    if (rawModel.providerID !== OPENCODE_GO_PROVIDER_ID || rawModel.enabled === false) continue;
    if (rawModel.type !== undefined && rawModel.type !== 'chat') continue;
    const baseModel = (rawModel.modelID ?? rawModel.id).trim();
    if (!baseModel) continue;
    let group = groups.get(baseModel);
    if (!group) {
      group = { baseModel, model: toGatewayModelId(baseModel), variants: [] };
      groups.set(baseModel, group);
    }
    for (const variantId of expandOpencodeModelVariants(baseModel, rawModel.variants)) {
      const prefixed = `${GATEWAY_PROVIDER_ID}/${variantId}`;
      if (!group.variants.includes(prefixed)) group.variants.push(prefixed);
    }
  }
  return [...groups.values()];
}
