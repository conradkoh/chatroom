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

export function isGatewayProviderAvailable(providers: readonly { providerID: string }[]): boolean {
  return providers.some((provider) => provider.providerID === LOCAL_GATEWAY_PROVIDER_ID);
}

export function getGatewayUnavailableMessage(model: string): string {
  return `AI Gateway is unavailable for ${model}. Start the gateway in the daemon or choose an opencode-go model.`;
}
