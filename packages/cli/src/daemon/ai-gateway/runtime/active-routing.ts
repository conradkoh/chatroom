import type { HarnessGatewayRouting } from '../types.js';

interface ActiveAiGatewayState {
  routing: HarnessGatewayRouting;
  piModelsPath?: string;
}

let active: ActiveAiGatewayState | undefined;

/**
 * Process composition seam for harness helpers. Only `startDaemon` sets a routing
 * descriptor; harness config builders read it without mutating user config files.
 */
export function setActiveAiGatewayRouting(
  routing: HarnessGatewayRouting | undefined,
  piModelsPath?: string
): void {
  if (!routing) {
    active = undefined;
    return;
  }
  active = {
    routing: { baseUrl: routing.baseUrl, token: routing.token },
    ...(piModelsPath ? { piModelsPath } : {}),
  };
}

export function getActiveAiGatewayRouting(): HarnessGatewayRouting | undefined {
  if (!active) return undefined;
  return { baseUrl: active.routing.baseUrl, token: active.routing.token };
}

export function getActiveAiGatewayPiModelsPath(): string | undefined {
  return active?.piModelsPath;
}
