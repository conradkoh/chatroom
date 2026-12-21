import { afterEach, describe, expect, it } from 'vitest';

import { assertGatewayModelSelection } from './selection.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { setActiveAIGatewayAvailability } from '../index.js';
import { setActiveAIGatewayRouting } from '../runtime/active-routing.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' };
const RAW_MODEL: OpencodeProviderModel = {
  id: 'deepseek-v4.1-flash',
  modelID: 'deepseek-v4.1-flash',
  providerID: 'opencode-go',
  name: 'DeepSeek V4.1 Flash',
};
const DEEPSEEK_GATEWAY_MODEL = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
} as const;

afterEach(() => {
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

describe('assertGatewayModelSelection', () => {
  it.each(['opencode-sdk', 'pi-sdk', 'deepseek-sdk'] as const)(
    'is a no-op for bare models on %s',
    (harness) => {
      setActiveAIGatewayRouting(undefined);
      setActiveAIGatewayAvailability({ ready: true, enabled: false });
      expect(() =>
        assertGatewayModelSelection('opencode-go/deepseek-v4.1-flash', harness)
      ).not.toThrow();
    }
  );

  it('is a no-op for a non-gateway DeepSeek direct model', () => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: false, enabled: false });
    expect(() =>
      assertGatewayModelSelection('deepseek-official/deepseek-flash[thinking=high]', 'deepseek-sdk')
    ).not.toThrow();
  });

  it.each([
    ['opencode-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['opencode-sdk', 'Chatroom-Local-AI-Gateway/deepseek-v4.1-flash'],
    ['pi-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['pi-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'],
    ['deepseek-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['deepseek-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'],
  ] as const)(
    'throws the gateway-unavailable error for %s model %s when routing is absent',
    (harness, model) => {
      setActiveAIGatewayRouting(undefined);
      setActiveAIGatewayAvailability({ ready: false, enabled: false });
      expect(() => assertGatewayModelSelection(model, harness)).toThrow(
        `AI Gateway is unavailable, so model ${model} cannot run. Start the AI Gateway in the daemon and try again.`
      );
    }
  );

  it.each([
    ['opencode-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['opencode-sdk', 'Chatroom-Local-AI-Gateway/deepseek-v4.1-flash'],
    ['pi-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['pi-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'],
    ['deepseek-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash'],
    ['deepseek-sdk', 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'],
  ] as const)(
    'throws the disabled error for %s model %s when the gateway is ready and disabled',
    (harness, model) => {
      setActiveAIGatewayRouting(undefined);
      setActiveAIGatewayAvailability({ ready: true, enabled: false });
      expect(() => assertGatewayModelSelection(model, harness)).toThrow(
        `AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model ${model}.`
      );
    }
  );

  it('throws the catalog-unavailable error for opencode-sdk when routing exists but no catalog', () => {
    setActiveAIGatewayRouting(ROUTING);
    expect(() =>
      assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', 'opencode-sdk')
    ).toThrow(
      'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when OpenCode is available.'
    );
  });

  it('allows pi-sdk when routing exists without an OpenCode catalog', () => {
    setActiveAIGatewayRouting(ROUTING);
    expect(() =>
      assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', 'pi-sdk')
    ).not.toThrow();
  });

  it('throws the catalog-unavailable error for deepseek-sdk when routing exists but no DeepSeek models', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [RAW_MODEL]);
    expect(() =>
      assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', 'deepseek-sdk')
    ).toThrow(
      'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when the DeepSeek gateway model definitions are available.'
    );
  });

  it('allows deepseek-sdk when routing and DeepSeek models are present with no OpenCode catalog', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [DEEPSEEK_GATEWAY_MODEL],
    });
    expect(() =>
      assertGatewayModelSelection(
        'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]',
        'deepseek-sdk'
      )
    ).not.toThrow();
  });

  it('keeps the opencode-sdk catalog error when only DeepSeek models are present', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [DEEPSEEK_GATEWAY_MODEL],
    });
    expect(() =>
      assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', 'opencode-sdk')
    ).toThrow(
      'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when OpenCode is available.'
    );
  });

  it.each(['opencode-sdk', 'pi-sdk'] as const)(
    'allows both harnesses when routing and the OpenCode catalog are ready for %s',
    (harness) => {
      setActiveAIGatewayRouting(ROUTING, undefined, [RAW_MODEL]);
      expect(() =>
        assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', harness)
      ).not.toThrow();
    }
  );
});
