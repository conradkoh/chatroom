import { afterEach, describe, expect, it } from 'vitest';

import {
  getActiveAIGatewayAvailability,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayPiModelsPath,
  getActiveAIGatewayRouting,
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from './active-routing.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';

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
  it('exposes only baseUrl, the Pi models path, and the OpenCode models', () => {
    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567' }, '/tmp/pi-models.json', [MODEL]);
    const active = getActiveAIGatewayRouting();
    expect(active).toEqual({ baseUrl: 'http://127.0.0.1:4567' });
    expect(Object.keys(active ?? {})).toEqual(['baseUrl']);
    expect(getActiveAIGatewayPiModelsPath()).toBe('/tmp/pi-models.json');
    expect(getActiveAIGatewayOpencodeModels()).toEqual([MODEL]);
  });

  it('omits the Pi path when not supplied and clears all state on undefined', () => {
    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567' }, undefined, [MODEL]);
    expect(getActiveAIGatewayRouting()).toEqual({ baseUrl: 'http://127.0.0.1:4567' });
    expect(getActiveAIGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAIGatewayOpencodeModels()).toEqual([MODEL]);

    setActiveAIGatewayRouting(undefined);
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAIGatewayOpencodeModels()).toEqual([]);
  });

  it('defaults availability to not ready and disabled', () => {
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
  });

  it('stores availability as a defensive copy and keeps it when routing clears', () => {
    setActiveAIGatewayAvailability({ ready: true, enabled: false });
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: false });

    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567' });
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
