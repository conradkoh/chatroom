import {
  getActiveAIGatewayAvailability,
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
} from '../runtime/active-routing.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';

export type GatewayHarness = 'opencode-sdk' | 'pi-sdk' | 'deepseek-sdk';

function isGatewaySelection(selection: string): boolean {
  return selection.toLowerCase().startsWith(`${GATEWAY_PROVIDER_ID}/`);
}

function gatewayInactiveError(selection: string): Error {
  const availability = getActiveAIGatewayAvailability();
  if (availability.ready && !availability.enabled) {
    return new Error(
      `AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model ${selection}.`
    );
  }
  return new Error(
    `AI Gateway is unavailable, so model ${selection} cannot run. Start the AI Gateway in the daemon and try again.`
  );
}

function assertOpencodeGatewayCatalog(selection: string, harness: GatewayHarness): void {
  if (harness !== 'opencode-sdk') return;
  if (getActiveAIGatewayOpencodeModels().length > 0) return;
  throw new Error(
    `AI Gateway model catalog is unavailable, so model ${selection} cannot run. Retry when OpenCode is available.`
  );
}

function assertDeepseekGatewayCatalog(selection: string, harness: GatewayHarness): void {
  if (harness !== 'deepseek-sdk') return;
  if (getActiveAIGatewayDeepseekModels().length > 0) return;
  throw new Error(
    `AI Gateway model catalog is unavailable, so model ${selection} cannot run. Retry when the DeepSeek gateway model definitions are available.`
  );
}

/**
 * Refuse a saved gateway model selection before spawn or session creation when
 * the gateway is disabled, not ready, or the harness's gateway model catalog is
 * unavailable. Never falls back to the direct provider.
 */
export function assertGatewayModelSelection(model: string, harness: GatewayHarness): void {
  const selection = model.trim();
  if (!isGatewaySelection(selection)) return;
  if (!getActiveAIGatewayRouting()) throw gatewayInactiveError(selection);
  assertOpencodeGatewayCatalog(selection, harness);
  assertDeepseekGatewayCatalog(selection, harness);
}
