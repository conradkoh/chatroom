import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface ActiveAiGatewayConfig {
  routing: HarnessGatewayRouting;
  piModelsPath?: string;
  opencodeModels: readonly OpencodeProviderModel[];
}

let active: ActiveAiGatewayConfig | undefined;

/**
 * Process composition seam for harness helpers. Only `startDaemon` sets a routing
 * descriptor; harness config builders read it without mutating user config files.
 */
export function setActiveAiGatewayRouting(
  routing: HarnessGatewayRouting | undefined,
  piModelsPath?: string,
  opencodeModels: readonly OpencodeProviderModel[] = []
): void {
  if (!routing) {
    active = undefined;
    return;
  }
  active = {
    routing: { baseUrl: routing.baseUrl, token: routing.token },
    ...(piModelsPath ? { piModelsPath } : {}),
    opencodeModels: [...opencodeModels],
  };
}

export function getActiveAiGatewayRouting(): HarnessGatewayRouting | undefined {
  if (!active) return undefined;
  return { baseUrl: active.routing.baseUrl, token: active.routing.token };
}

export function getActiveAiGatewayPiModelsPath(): string | undefined {
  return active?.piModelsPath;
}

export function getActiveAiGatewayOpencodeModels(): readonly OpencodeProviderModel[] {
  return active?.opencodeModels ?? [];
}
