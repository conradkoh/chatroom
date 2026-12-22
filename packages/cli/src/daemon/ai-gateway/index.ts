export * from './errors.js';
export * from './types.js';
export { createAIGateway } from './runtime/ai-gateway-runtime.js';
export type { AIGatewayRuntime } from './runtime/ai-gateway-runtime.js';
export { registerAIGatewaySocketHandlers } from './socket/handlers.js';
export { applyActiveOpencodeGatewayEnv } from '../infrastructure/local/harness/gateway-routing/opencode-routing.js';
export { getActivePiModelRuntimeOptions } from '../infrastructure/local/harness/gateway-routing/pi-routing.js';
export { assertGatewayModelSelection } from '../infrastructure/local/harness/gateway-routing/selection.js';
export {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from '../infrastructure/local/harness/gateway-routing/active-routing.js';
export {
  DEEPSEEK_GATEWAY_API_KEY_ENV,
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
} from '../infrastructure/local/harness/gateway-routing/deepseek-routing.js';
// fallow-ignore-next-line unused-export
export { getActiveAIGatewayAvailability } from '../infrastructure/local/harness/gateway-routing/active-routing.js';
// fallow-ignore-next-line unused-export
export { setActiveAIGatewayAvailability } from '../infrastructure/local/harness/gateway-routing/active-routing.js';
