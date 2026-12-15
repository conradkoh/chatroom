import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface ActiveAIGatewayConfig {
  routing: HarnessGatewayRouting;
  piModelsPath?: string;
  opencodeModels: readonly OpencodeProviderModel[];
}

let active: ActiveAIGatewayConfig | undefined;

/**
 * Process composition seam for harness helpers. Only `startDaemon` sets a routing
 * descriptor; harness config builders read it without mutating user config files.
 */
export function setActiveAIGatewayRouting(
  routing: HarnessGatewayRouting | undefined,
  piModelsPath?: string,
  opencodeModels: readonly OpencodeProviderModel[] = []
): void {
  if (!routing) {
    active = undefined;
    return;
  }
  active = {
    routing: { baseUrl: routing.baseUrl },
    ...(piModelsPath ? { piModelsPath } : {}),
    opencodeModels: [...opencodeModels],
  };
}

export function getActiveAIGatewayRouting(): HarnessGatewayRouting | undefined {
  if (!active) return undefined;
  return { baseUrl: active.routing.baseUrl };
}

export function getActiveAIGatewayPiModelsPath(): string | undefined {
  return active?.piModelsPath;
}

export function getActiveAIGatewayOpencodeModels(): readonly OpencodeProviderModel[] {
  return active?.opencodeModels ?? [];
}
