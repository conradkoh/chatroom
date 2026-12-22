/** Shared constants and routing shape for harness gateway routing. */

export const GATEWAY_PROVIDER_ID = 'chatroom-local-ai-gateway';
export const GATEWAY_TOKEN_HEADER = 'x-chatroom-gateway-token';

export interface HarnessGatewayRouting {
  baseUrl: string;
  token: string;
}
