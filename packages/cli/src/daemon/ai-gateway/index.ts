export * from './errors.js';
export * from './types.js';
export { createAiGateway } from './runtime/ai-gateway-runtime.js';
export type { AiGatewayRuntime } from './runtime/ai-gateway-runtime.js';
export { registerAiGatewaySocketHandlers } from './socket/handlers.js';
export {
  applyActiveOpencodeGatewayEnv,
  withOpencodeGatewayEnv,
} from './harness/opencode-routing.js';
export { getActivePiModelRuntimeOptions } from './harness/pi-routing.js';
export { assertGatewayModelSelection } from './harness/selection.js';
export type { GatewayHarness } from './harness/selection.js';
export { toGatewayModelId, toPrecedenceModelId } from './runtime/model-catalog.js';
export {
  getActiveAiGatewayOpencodeModels,
  getActiveAiGatewayRouting,
  setActiveAiGatewayRouting,
} from './runtime/active-routing.js';
