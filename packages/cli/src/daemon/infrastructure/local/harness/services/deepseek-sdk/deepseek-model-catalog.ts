// fallow-ignore-file complexity
/**
 * DeepSeek Harness model catalog and route parsing.
 *
 * The direct provider `deepseek-official` lists the runtime's built-in models
 * (`deepseek-flash` and `deepseek-v4-pro`, mirrored from
 * `@deepseek-ai/dsh-llm-deepseek@0.3.0-rc.4` `DEFAULT_MODELS`) with the
 * `[thinking=<level>]` daemon-side variants. The `chatroom-local-ai-gateway`
 * provider appears only while active routing exists with non-empty gateway-owned
 * DeepSeek definitions. No OpenCode or Pi catalog is read.
 */

import {
  DEEPSEEK_MODEL_VARIANT_COMBINATIONS,
  DEEPSEEK_THINKING_LEVEL_VALUES,
} from '@workspace/backend/src/domain/entities/harness/deepseek-sdk.model-variants.js';
import {
  decodeModelVariant,
  encodeModelVariant,
  validateModelVariantParams,
} from '@workspace/backend/src/domain/entities/harness/model-variant.js';

import type { DeepseekGatewayModelDefinition } from '../../../../../ai-gateway/harness/deepseek-routing.js';
import {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import { GATEWAY_PROVIDER_ID } from '../../../../../ai-gateway/types.js';
import type { ModelInfo } from '../../../../../domain/entities/bound-harness.js';
import type { PublishedProvider } from '../../../../../domain/entities/machine-capabilities.js';

// fallow-ignore-next-line unused-export
export const DEEPSEEK_DIRECT_PROVIDER_ID = 'deepseek-official';

// Mirrors @deepseek-ai/dsh-llm-deepseek@0.3.0-rc.4 src/models.ts DEFAULT_MODELS.
// fallow-ignore-next-line unused-export
export const DEEPSEEK_DIRECT_MODELS = [
  { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1_048_576 },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', contextWindow: 1_048_576 },
] as const;

export interface DeepseekRoute {
  provider: string;
  model: string;
  reasoningEffort?: string | undefined;
}

function reasoningLevelsOf(model: DeepseekGatewayModelDefinition): string[] {
  if (!model.reasoningEfforts) return [];
  return Object.entries(model.reasoningEfforts)
    .filter(([, value]) => value !== undefined)
    .map(([level]) => level);
}

/** Base id first, then one `[thinking=<level>]` id per level. */
// fallow-ignore-next-line unused-export
export function expandDeepseekModelVariantIds(
  baseId: string,
  levels: readonly string[] = DEEPSEEK_THINKING_LEVEL_VALUES
): string[] {
  return [baseId, ...levels.map((level) => encodeModelVariant(baseId, { thinking: level }))];
}

/** Gateway definitions that are visible right now; empty while routing is absent. */
function activeGatewayDefinitions(): readonly DeepseekGatewayModelDefinition[] {
  if (!getActiveAIGatewayRouting()) return [];
  return getActiveAIGatewayDeepseekModels();
}

function directProviderModels(): { modelID: string; name: string }[] {
  const models: { modelID: string; name: string }[] = [];
  for (const model of DEEPSEEK_DIRECT_MODELS) {
    models.push({ modelID: model.id, name: model.name });
    for (const level of DEEPSEEK_THINKING_LEVEL_VALUES) {
      models.push({
        modelID: encodeModelVariant(model.id, { thinking: level }),
        name: `${model.name} [thinking=${level}]`,
      });
    }
  }
  return models;
}

function gatewayProviderModels(
  definitions: readonly DeepseekGatewayModelDefinition[]
): { modelID: string; name: string }[] {
  const models: { modelID: string; name: string }[] = [];
  for (const definition of definitions) {
    const baseName = definition.name ?? definition.id;
    models.push({ modelID: definition.id, name: baseName });
    for (const level of reasoningLevelsOf(definition)) {
      models.push({
        modelID: encodeModelVariant(definition.id, { thinking: level }),
        name: `${baseName} [thinking=${level}]`,
      });
    }
  }
  return models;
}

/** Flat `provider/model[variant]` ids for every listed DeepSeek model. */
export function listDeepseekModelIds(): string[] {
  return listDeepseekProviders().flatMap((provider) =>
    provider.models.map((model) => `${provider.providerID}/${model.modelID}`)
  );
}

/** Provider + model listing for the direct provider and, while active, the gateway provider. */
export function listDeepseekProviders(): readonly PublishedProvider[] {
  const providers: PublishedProvider[] = [
    {
      providerID: DEEPSEEK_DIRECT_PROVIDER_ID,
      name: 'DeepSeek',
      models: directProviderModels(),
    },
  ];
  const definitions = activeGatewayDefinitions();
  if (definitions.length > 0) {
    providers.push({
      providerID: GATEWAY_PROVIDER_ID,
      name: 'Chatroom Local AI Gateway',
      models: gatewayProviderModels(definitions),
    });
  }
  return providers;
}

/** Flat model infos for `BoundHarness.models()`. */
export function listDeepseekModelInfos(): readonly ModelInfo[] {
  return listDeepseekProviders().flatMap((provider) =>
    provider.models.map((model) => ({
      id: `${provider.providerID}/${model.modelID}`,
      name: model.name,
      provider: provider.providerID,
    }))
  );
}

/**
 * Strict decode of `provider/model[thinking=<level>]` into a route tuple.
 * Throws on a malformed variant, a missing provider, or an unsupported provider.
 */
export function parseDeepseekModel(model: string): DeepseekRoute {
  const trimmed = model.trim();
  if (trimmed.length === 0) throw new Error('DeepSeek model is required');

  let decoded;
  try {
    decoded = decodeModelVariant(trimmed);
  } catch (error) {
    throw new Error(
      `Invalid DeepSeek model "${model}": ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const validated = validateModelVariantParams(decoded, DEEPSEEK_MODEL_VARIANT_COMBINATIONS);
  const slash = validated.model.indexOf('/');
  if (slash <= 0 || slash === validated.model.length - 1) {
    throw new Error(`DeepSeek model "${model}" must use the form <provider>/<model>.`);
  }
  const provider = validated.model.slice(0, slash);
  const baseModel = validated.model.slice(slash + 1);
  if (provider !== DEEPSEEK_DIRECT_PROVIDER_ID && provider !== GATEWAY_PROVIDER_ID) {
    throw new Error(
      `Unsupported DeepSeek provider "${provider}". Use ${DEEPSEEK_DIRECT_PROVIDER_ID} or ${GATEWAY_PROVIDER_ID}.`
    );
  }
  const thinking = validated.params.thinking;
  return {
    provider,
    model: baseModel,
    ...(thinking ? { reasoningEffort: thinking } : {}),
  };
}

/**
 * Parse a model id and check that the route exists in the current catalog.
 * A gateway route requires active routing and a matching gateway definition;
 * a requested reasoning level must be declared by that definition.
 */
export function resolveDeepseekRoute(model: string): DeepseekRoute {
  const route = parseDeepseekModel(model);
  if (route.provider === DEEPSEEK_DIRECT_PROVIDER_ID) {
    if (!DEEPSEEK_DIRECT_MODELS.some((entry) => entry.id === route.model)) {
      const available = DEEPSEEK_DIRECT_MODELS.map((entry) => entry.id).join(', ');
      throw new Error(
        `DeepSeek model "${route.model}" is not available on ${DEEPSEEK_DIRECT_PROVIDER_ID}. Use one of: ${available}.`
      );
    }
    return route;
  }

  const definitions = activeGatewayDefinitions();
  const definition = definitions.find((entry) => entry.id === route.model);
  if (!definition) {
    throw new Error(
      `DeepSeek gateway model "${route.model}" is not available. Choose a model from the DeepSeek gateway model list.`
    );
  }
  if (route.reasoningEffort !== undefined) {
    const levels = reasoningLevelsOf(definition);
    if (!levels.includes(route.reasoningEffort)) {
      throw new Error(
        `DeepSeek gateway model "${route.model}" does not support reasoning effort "${route.reasoningEffort}".`
      );
    }
  }
  return route;
}

/** Compare two routes for the fixed-model check on a running session. */
export function deepseekRoutesEqual(a: DeepseekRoute, b: DeepseekRoute): boolean {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    (a.reasoningEffort ?? '') === (b.reasoningEffort ?? '')
  );
}
