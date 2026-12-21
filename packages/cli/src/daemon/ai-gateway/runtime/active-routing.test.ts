import { afterEach, describe, expect, it } from 'vitest';

import {
  getActiveAIGatewayAvailability,
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayPiModelsPath,
  getActiveAIGatewayRouting,
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from './active-routing.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { HarnessGatewayRouting } from '../types.js';

const MODEL: OpencodeProviderModel = {
  id: 'deepseek-v4.1-flash',
  modelID: 'deepseek-v4.1-flash',
  providerID: 'opencode-go',
  name: 'DeepSeek V4.1 Flash',
};

afterEach(() => {
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

describe('active AI Gateway routing', () => {
  it('copies only baseUrl and token, the Pi models path, and the OpenCode models', () => {
    const routing = {
      baseUrl: 'http://127.0.0.1:4567',
      token: 'gateway-token',
      extra: 'ignored',
    } as unknown as HarnessGatewayRouting;
    setActiveAIGatewayRouting(routing, '/tmp/pi-models.json', [MODEL]);
    const active = getActiveAIGatewayRouting();
    expect(active).toEqual({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    expect(Object.keys(active ?? {}).sort()).toEqual(['baseUrl', 'token']);
    expect(getActiveAIGatewayPiModelsPath()).toBe('/tmp/pi-models.json');
    expect(getActiveAIGatewayOpencodeModels()).toEqual([MODEL]);
  });

  it('returns defensive copies and clears all state on undefined', () => {
    setActiveAIGatewayRouting(
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      undefined,
      [MODEL]
    );
    const active = getActiveAIGatewayRouting();
    if (!active) throw new Error('expected active routing');
    active.baseUrl = 'http://127.0.0.1:9999';
    active.token = 'mutated';
    expect(getActiveAIGatewayRouting()).toEqual({
      baseUrl: 'http://127.0.0.1:4567',
      token: 'gateway-token',
    });
    expect(getActiveAIGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAIGatewayOpencodeModels()).toEqual([MODEL]);

    setActiveAIGatewayRouting(undefined);
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAIGatewayOpencodeModels()).toEqual([]);
  });

  it('stores DeepSeek models and the patch path as defensive copies and clears them on undefined', () => {
    const deepseekModel = {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
    };
    setActiveAIGatewayRouting(
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      '/tmp/pi-models.json',
      [MODEL],
      { patchPath: '/tmp/deepseek-gateway.patch.yml', models: [deepseekModel] }
    );

    expect(getActiveAIGatewayDeepseekPatchPath()).toBe('/tmp/deepseek-gateway.patch.yml');
    const models = getActiveAIGatewayDeepseekModels();
    expect(models).toEqual([deepseekModel]);
    (models[0] as { id: string }).id = 'mutated';
    models[0]!.reasoningEfforts!.high = 'mutated';
    expect(getActiveAIGatewayDeepseekModels()[0]).toEqual(deepseekModel);

    // Existing Pi and OpenCode state stays unchanged.
    expect(getActiveAIGatewayPiModelsPath()).toBe('/tmp/pi-models.json');
    expect(getActiveAIGatewayOpencodeModels()).toEqual([MODEL]);

    setActiveAIGatewayRouting(undefined);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
  });

  it('leaves DeepSeek state empty for calls without the fourth argument', () => {
    setActiveAIGatewayRouting(
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      undefined,
      [MODEL]
    );
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
  });

  it('defaults availability to not ready and disabled', () => {
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
  });

  it('stores availability as a defensive copy and keeps it when routing clears', () => {
    setActiveAIGatewayAvailability({ ready: true, enabled: false });
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: false });

    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    setActiveAIGatewayAvailability({ ready: true, enabled: true });
    const returned = getActiveAIGatewayAvailability();
    returned.ready = false;
    returned.enabled = false;
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });

    setActiveAIGatewayRouting(undefined);
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
  });
});
