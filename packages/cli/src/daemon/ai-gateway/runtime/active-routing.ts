import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface ActiveAIGatewayConfig {
  routing: HarnessGatewayRouting;
  piModelsPath?: string;
  opencodeModels: readonly OpencodeProviderModel[];
}

export interface AIGatewayAvailability {
  ready: boolean;
  enabled: boolean;
}

let active: ActiveAIGatewayConfig | undefined;
let availability: AIGatewayAvailability = { ready: false, enabled: false };

/**
 * Process composition seam for harness helpers. The AI Gateway runtime owns routing
 * publication; harness config builders read it without mutating user config files.
 * Clearing routing does not change availability: the runtime sets both explicitly.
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
    routing: { baseUrl: routing.baseUrl, token: routing.token },
    ...(piModelsPath ? { piModelsPath } : {}),
    opencodeModels: [...opencodeModels],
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

/** Publish whether the gateway process is ready and whether saved connections enable it. */
export function setActiveAIGatewayAvailability(next: AIGatewayAvailability): void {
  availability = { ready: next.ready, enabled: next.enabled };
}

/** Read the current gateway readiness and enabled state. */
export function getActiveAIGatewayAvailability(): AIGatewayAvailability {
  return { ready: availability.ready, enabled: availability.enabled };
}
