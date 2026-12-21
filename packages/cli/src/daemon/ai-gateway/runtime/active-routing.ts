import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { DeepseekGatewayModelDefinition } from '../harness/deepseek-routing.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface ActiveAIGatewayConfig {
  routing: HarnessGatewayRouting;
  piModelsPath?: string;
  opencodeModels: readonly OpencodeProviderModel[];
  deepseek?: {
    patchPath?: string;
    models: readonly DeepseekGatewayModelDefinition[];
  };
}

export interface ActiveAIGatewayDeepseekConfig {
  patchPath?: string;
  models: readonly DeepseekGatewayModelDefinition[];
}

export interface AIGatewayAvailability {
  ready: boolean;
  enabled: boolean;
}

let active: ActiveAIGatewayConfig | undefined;
let availability: AIGatewayAvailability = { ready: false, enabled: false };

function cloneDeepseekModel(model: DeepseekGatewayModelDefinition): DeepseekGatewayModelDefinition {
  return {
    ...model,
    ...(model.reasoningEfforts ? { reasoningEfforts: { ...model.reasoningEfforts } } : {}),
  };
}

/**
 * Process composition seam for harness helpers. The AI Gateway runtime owns routing
 * publication; harness config builders read it without mutating user config files.
 * Clearing routing does not change availability: the runtime sets both explicitly.
 */
// fallow-ignore-next-line complexity
export function setActiveAIGatewayRouting(
  routing: HarnessGatewayRouting | undefined,
  piModelsPath?: string,
  opencodeModels: readonly OpencodeProviderModel[] = [],
  deepseek?: ActiveAIGatewayDeepseekConfig
): void {
  if (!routing) {
    active = undefined;
    return;
  }
  active = {
    routing: { baseUrl: routing.baseUrl, token: routing.token },
    ...(piModelsPath ? { piModelsPath } : {}),
    opencodeModels: [...opencodeModels],
    ...(deepseek
      ? {
          deepseek: {
            ...(deepseek.patchPath ? { patchPath: deepseek.patchPath } : {}),
            models: deepseek.models.map(cloneDeepseekModel),
          },
        }
      : {}),
  };
}

export function getActiveAIGatewayRouting(): HarnessGatewayRouting | undefined {
  if (!active) return undefined;
  return { baseUrl: active.routing.baseUrl, token: active.routing.token };
}

export function getActiveAIGatewayPiModelsPath(): string | undefined {
  return active?.piModelsPath;
}

export function getActiveAIGatewayOpencodeModels(): readonly OpencodeProviderModel[] {
  return active?.opencodeModels ?? [];
}

/** DeepSeek gateway model definitions published with the active routing, or empty. */
export function getActiveAIGatewayDeepseekModels(): readonly DeepseekGatewayModelDefinition[] {
  return (active?.deepseek?.models ?? []).map(cloneDeepseekModel);
}

/** Daemon-managed DeepSeek gateway patch path, or undefined while routing is inactive. */
export function getActiveAIGatewayDeepseekPatchPath(): string | undefined {
  return active?.deepseek?.patchPath;
}

/** Publish whether the gateway process is ready and whether saved connections enable it. */
export function setActiveAIGatewayAvailability(next: AIGatewayAvailability): void {
  availability = { ready: next.ready, enabled: next.enabled };
}

/** Read the current gateway readiness and enabled state. */
export function getActiveAIGatewayAvailability(): AIGatewayAvailability {
  return { ready: availability.ready, enabled: availability.enabled };
}
