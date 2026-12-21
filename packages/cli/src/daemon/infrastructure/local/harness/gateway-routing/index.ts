/** Public routing surface used by the harness adapters and the AI Gateway slice. */

export {
  GATEWAY_PROVIDER_ID,
  GATEWAY_TOKEN_HEADER,
  type HarnessGatewayRouting,
} from './constants.js';
export { applyActiveOpencodeGatewayEnv } from './opencode-routing.js';
export { getActivePiModelRuntimeOptions } from './pi-routing.js';
export { assertGatewayModelSelection, type GatewayHarness } from './selection.js';
export {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayPiModelsPath,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
  type ActiveAIGatewayConfig,
  type ActiveAIGatewayDeepseekConfig,
} from './active-routing.js';
export {
  DEEPSEEK_GATEWAY_API_KEY_ENV,
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
  type DeepseekGatewayModelDefinition,
} from './deepseek-routing.js';
export {
  getActiveAIGatewayAvailability,
  setActiveAIGatewayAvailability,
  type AIGatewayAvailability,
} from './active-routing.js';
