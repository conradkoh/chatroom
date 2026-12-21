export * from './errors.js';
export * from './types.js';
export { createAIGateway } from './runtime/ai-gateway-runtime.js';
export type { AIGatewayRuntime } from './runtime/ai-gateway-runtime.js';
export { registerAIGatewaySocketHandlers } from './socket/handlers.js';
export { applyActiveOpencodeGatewayEnv } from './harness/opencode-routing.js';
export { getActivePiModelRuntimeOptions } from './harness/pi-routing.js';
export { assertGatewayModelSelection } from './harness/selection.js';
export {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from './runtime/active-routing.js';
export {
  DEEPSEEK_GATEWAY_API_KEY_ENV,
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
} from './harness/deepseek-routing.js';
// fallow-ignore-next-line unused-export
export { getActiveAIGatewayAvailability } from './runtime/active-routing.js';
// fallow-ignore-next-line unused-export
export { setActiveAIGatewayAvailability } from './runtime/active-routing.js';
