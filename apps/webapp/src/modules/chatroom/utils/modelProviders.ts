export const DIRECT_OPENCODE_PROVIDER_ID = 'opencode-go';
export const LOCAL_GATEWAY_PROVIDER_ID = 'chatroom-local-ai-gateway';

export function getProviderPathLabel(providerID: string, fallbackName: string): string {
  if (providerID === DIRECT_OPENCODE_PROVIDER_ID) return 'opencode-go · direct';
  if (providerID === LOCAL_GATEWAY_PROVIDER_ID) return 'chatroom-local-ai-gateway';
  return fallbackName;
}

export function isLocalGatewayModel(value: string | null | undefined): boolean {
  if (!value) return false;
  return (
    value === LOCAL_GATEWAY_PROVIDER_ID ||
    value.startsWith(`${LOCAL_GATEWAY_PROVIDER_ID}/`) ||
    value.startsWith(`${LOCAL_GATEWAY_PROVIDER_ID}::`)
  );
}

/** Availability of a selected AI Gateway model in the machine model catalog. */
export type GatewayModelAvailability = 'not-gateway' | 'loading' | 'available' | 'unavailable';

/**
 * Derive the gateway availability of a selected model. An unresolved catalog has not proven the
 * model unavailable, so it reads `loading` instead of `unavailable`.
 */
export function getGatewayModelAvailability(
  model: string | null | undefined,
  availableModels: readonly string[],
  modelsLoading: boolean
): GatewayModelAvailability {
  if (!model || !isLocalGatewayModel(model)) return 'not-gateway';
  if (modelsLoading) return 'loading';
  return availableModels.includes(model) ? 'available' : 'unavailable';
}

export function getGatewayUnavailableMessage(model: string): string {
  return `AI Gateway is not available for ${model}. Open the AI Gateway app to check its status, or choose an opencode-go model.`;
}
