import { afterEach, describe, expect, it } from 'vitest';

import {
  DEEPSEEK_DIRECT_MODELS,
  DEEPSEEK_DIRECT_PROVIDER_ID,
  deepseekRoutesEqual,
  expandDeepseekModelVariantIds,
  listDeepseekModelIds,
  listDeepseekModelInfos,
  listDeepseekProviders,
  parseDeepseekModel,
  resolveDeepseekRoute,
} from './deepseek-model-catalog.js';
import {
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' };
const GATEWAY_DEFINITION = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
} as const;

afterEach(() => {
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

describe('DeepSeek direct catalog', () => {
  it('always lists the two direct models with base and thinking variants', () => {
    const ids = listDeepseekModelIds();
    expect(ids).toEqual([
      'deepseek-official/deepseek-flash',
      'deepseek-official/deepseek-flash[thinking=off]',
      'deepseek-official/deepseek-flash[thinking=low]',
      'deepseek-official/deepseek-flash[thinking=high]',
      'deepseek-official/deepseek-flash[thinking=max]',
      'deepseek-official/deepseek-v4-pro',
      'deepseek-official/deepseek-v4-pro[thinking=off]',
      'deepseek-official/deepseek-v4-pro[thinking=low]',
      'deepseek-official/deepseek-v4-pro[thinking=high]',
      'deepseek-official/deepseek-v4-pro[thinking=max]',
    ]);
    expect(DEEPSEEK_DIRECT_MODELS.map((model) => model.contextWindow)).toEqual([
      1_048_576, 1_048_576,
    ]);
  });

  it('publishes the direct provider with its confirmed display names and variant labels', () => {
    const providers = listDeepseekProviders();
    expect(providers.map((provider) => provider.providerID)).toEqual([DEEPSEEK_DIRECT_PROVIDER_ID]);
    const direct = providers[0]!;
    expect(direct.name).toBe('DeepSeek');
    expect(direct.models[0]).toEqual({
      modelID: 'deepseek-flash',
      name: 'DeepSeek-V4.1-Flash',
    });
    const flashHigh = direct.models.find(
      (model) => model.modelID === 'deepseek-flash[thinking=high]'
    );
    expect(flashHigh?.name).toBe('DeepSeek-V4.1-Flash [thinking=high]');
    expect(flashHigh?.name.split('[thinking=high]').length).toBe(2);
    expect(flashHigh?.name).not.toBe(direct.models[0]?.name);
    expect(direct.models.find((model) => model.modelID === 'deepseek-v4-pro')?.name).toBe(
      'DeepSeek-V4-Pro'
    );
  });

  it('listDeepseekModelInfos matches the provider listing', () => {
    expect(listDeepseekModelInfos().map((model) => model.id)).toEqual(listDeepseekModelIds());
  });
});

describe('DeepSeek gateway catalog', () => {
  it('omits the gateway provider while routing is absent', () => {
    expect(listDeepseekProviders().map((provider) => provider.providerID)).toEqual([
      DEEPSEEK_DIRECT_PROVIDER_ID,
    ]);
    expect(listDeepseekModelIds().some((id) => id.startsWith('chatroom-local-ai-gateway/'))).toBe(
      false
    );
  });

  it('omits the gateway provider when routing has no DeepSeek models', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [] });
    expect(listDeepseekProviders().map((provider) => provider.providerID)).toEqual([
      DEEPSEEK_DIRECT_PROVIDER_ID,
    ]);
  });

  it('lists the gateway provider with base and thinking variants while routing is active', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [GATEWAY_DEFINITION] });

    const providers = listDeepseekProviders();
    expect(providers.map((provider) => provider.providerID)).toEqual([
      DEEPSEEK_DIRECT_PROVIDER_ID,
      'chatroom-local-ai-gateway',
    ]);
    const gateway = providers[1]!;
    expect(gateway.name).toBe('Chatroom Local AI Gateway');
    expect(gateway.models).toEqual([
      { modelID: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
      {
        modelID: 'deepseek-v4.1-flash[thinking=off]',
        name: 'DeepSeek V4.1 Flash [thinking=off]',
      },
      {
        modelID: 'deepseek-v4.1-flash[thinking=low]',
        name: 'DeepSeek V4.1 Flash [thinking=low]',
      },
      {
        modelID: 'deepseek-v4.1-flash[thinking=high]',
        name: 'DeepSeek V4.1 Flash [thinking=high]',
      },
      {
        modelID: 'deepseek-v4.1-flash[thinking=max]',
        name: 'DeepSeek V4.1 Flash [thinking=max]',
      },
    ]);
    expect(listDeepseekModelIds()).toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'
    );
  });

  it('hides gateway entries on the next call after routing clears', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [GATEWAY_DEFINITION] });
    expect(listDeepseekProviders()).toHaveLength(2);
    setActiveAIGatewayRouting(undefined);
    expect(listDeepseekProviders()).toHaveLength(1);
    expect(
      listDeepseekModelInfos().some((model) => model.provider === 'chatroom-local-ai-gateway')
    ).toBe(false);
  });

  it('lists only the base id when a gateway definition declares no reasoningEfforts', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [{ id: 'plain-model', name: 'Plain Model' }],
    });
    const gateway = listDeepseekProviders().find(
      (provider) => provider.providerID === 'chatroom-local-ai-gateway'
    );
    expect(gateway?.models).toEqual([{ modelID: 'plain-model', name: 'Plain Model' }]);
  });
});

describe('DeepSeek route parsing and validation', () => {
  it('expands base id and thinking variants in order', () => {
    expect(expandDeepseekModelVariantIds('deepseek-flash')).toEqual([
      'deepseek-flash',
      'deepseek-flash[thinking=off]',
      'deepseek-flash[thinking=low]',
      'deepseek-flash[thinking=high]',
      'deepseek-flash[thinking=max]',
    ]);
  });

  it('parses a direct route with and without a thinking variant', () => {
    expect(parseDeepseekModel('deepseek-official/deepseek-flash')).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    expect(parseDeepseekModel('deepseek-official/deepseek-flash[thinking=high]')).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });
  });

  it('parses a gateway route with a thinking variant', () => {
    expect(
      parseDeepseekModel('chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=max]')
    ).toEqual({
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
    });
  });

  it.each([
    'deepseek-flash',
    'deepseek-official/deepseek-flash[thinking=bogus]',
    'deepseek-official/deepseek-flash[reasoning=high]',
    'opencode-go/deepseek-v4.1-flash',
    '',
  ])('rejects malformed model %p', (model) => {
    expect(() => parseDeepseekModel(model)).toThrow();
  });

  it('resolves a direct model and rejects an unknown direct model', () => {
    expect(resolveDeepseekRoute('deepseek-official/deepseek-v4-pro[thinking=low]')).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'low',
    });
    expect(() => resolveDeepseekRoute('deepseek-official/not-a-model')).toThrow(/not available/);
  });

  it('resolves a gateway model only with active definitions and a supported effort', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [GATEWAY_DEFINITION] });
    expect(
      resolveDeepseekRoute('chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=low]')
    ).toEqual({
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'low',
    });
    expect(() => resolveDeepseekRoute('chatroom-local-ai-gateway/unknown-model')).toThrow(
      /not available/
    );

    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [{ id: 'limited', name: 'Limited', reasoningEfforts: { off: null, low: 'low' } }],
    });
    expect(() => resolveDeepseekRoute('chatroom-local-ai-gateway/limited[thinking=max]')).toThrow(
      /does not support reasoning effort "max"/
    );
    expect(resolveDeepseekRoute('chatroom-local-ai-gateway/limited[thinking=low]')).toEqual({
      provider: 'chatroom-local-ai-gateway',
      model: 'limited',
      reasoningEffort: 'low',
    });
  });

  it('rejects a reasoning effort on a gateway model without reasoningEfforts', () => {
    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [{ id: 'plain-model', name: 'Plain Model' }],
    });
    expect(() =>
      resolveDeepseekRoute('chatroom-local-ai-gateway/plain-model[thinking=high]')
    ).toThrow(/does not support reasoning effort "high"/);
    expect(resolveDeepseekRoute('chatroom-local-ai-gateway/plain-model')).toEqual({
      provider: 'chatroom-local-ai-gateway',
      model: 'plain-model',
    });
  });

  it('compares routes including the reasoning level', () => {
    expect(
      deepseekRoutesEqual(
        { provider: 'deepseek-official', model: 'deepseek-flash' },
        { provider: 'deepseek-official', model: 'deepseek-flash' }
      )
    ).toBe(true);
    expect(
      deepseekRoutesEqual(
        { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
        { provider: 'deepseek-official', model: 'deepseek-flash' }
      )
    ).toBe(false);
  });
});
