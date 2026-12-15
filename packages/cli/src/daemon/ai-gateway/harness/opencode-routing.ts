import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { GATEWAY_TOKEN_HEADER } from '../config/token.js';
import {
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
} from '../runtime/active-routing.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';
import type { HarnessGatewayRouting } from '../types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripBaseUrl(
  settings: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!settings) return undefined;
  const copy = { ...settings };
  delete copy.baseURL;
  return Object.keys(copy).length > 0 ? copy : undefined;
}

function copyVariant(variant: {
  id: string;
  settings?: unknown;
  headers?: unknown;
  body?: unknown;
}): Record<string, unknown> {
  return {
    id: variant.id,
    ...(variant.settings !== undefined ? { settings: variant.settings } : {}),
    ...(variant.headers !== undefined ? { headers: variant.headers } : {}),
    ...(variant.body !== undefined ? { body: variant.body } : {}),
  };
}

function buildGatewayModelEntry(model: OpencodeProviderModel): Record<string, unknown> {
  const settings = stripBaseUrl(model.settings);
  return {
    name: model.name,
    ...(model.package !== undefined ? { package: model.package } : {}),
    ...(model.variants !== undefined
      ? { variants: model.variants.map((variant) => copyVariant(variant)) }
      : {}),
    ...(model.capabilities !== undefined ? { capabilities: model.capabilities } : {}),
    ...(model.compatibility !== undefined ? { compatibility: model.compatibility } : {}),
    ...(model.limit !== undefined ? { limit: model.limit } : {}),
    ...(settings !== undefined ? { settings } : {}),
  };
}

/**
 * Build the OpenCode custom provider that mirrors opencode-go models under the
 * gateway provider id. Returns undefined when there are no models to declare.
 */
// fallow-ignore-next-line unused-export
export function buildOpenCodeGatewayProvider(
  models: readonly OpencodeProviderModel[],
  routing: HarnessGatewayRouting
): Record<string, unknown> | undefined {
  const modelEntries: Record<string, unknown> = {};
  for (const model of models) {
    if (model.enabled === false) continue;
    const baseModelId = model.modelID ?? model.id;
    if (!baseModelId) continue;
    modelEntries[baseModelId] = buildGatewayModelEntry(model);
  }
  if (Object.keys(modelEntries).length === 0) return undefined;
  return {
    name: 'Chatroom Local AI Gateway',
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: routing.baseUrl },
    headers: { [GATEWAY_TOKEN_HEADER]: routing.token },
    models: modelEntries,
  };
}

/**
 * Build a child-process env that declares OpenCode's gateway provider, merging
 * any existing `OPENCODE_CONFIG_CONTENT` JSON. Leaves `providers["opencode-go"]`
 * untouched. An unparseable or non-object config payload is replaced with one
 * that declares the gateway provider. Returns `env` unchanged when routing is
 * undefined or there are no models to declare.
 */
// fallow-ignore-next-line unused-export
export function withOpencodeGatewayEnv(
  env: NodeJS.ProcessEnv,
  routing: HarnessGatewayRouting | undefined,
  models: readonly OpencodeProviderModel[] = []
): NodeJS.ProcessEnv {
  if (!routing) return env;
  const gatewayProvider = buildOpenCodeGatewayProvider(models, routing);
  if (!gatewayProvider) return env;

  let config: Record<string, unknown> = {};
  const existing = env.OPENCODE_CONFIG_CONTENT;
  if (existing && existing.trim()) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (isRecord(parsed)) config = parsed;
    } catch {
      // Replace an unusable payload so the gateway provider can still be declared.
    }
  }

  const providers = isRecord(config.providers) ? { ...config.providers } : {};
  providers[GATEWAY_PROVIDER_ID] = gatewayProvider;

  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, providers }),
  };
}

/** Apply the process-wide active gateway routing to an OpenCode child env. */
export function applyActiveOpencodeGatewayEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const routing = getActiveAIGatewayRouting();
  if (!routing) return env;
  return withOpencodeGatewayEnv(env, routing, getActiveAIGatewayOpencodeModels());
}
