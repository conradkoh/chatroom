import { afterEach, describe, expect, it } from 'vitest';

import {
  getActiveAiGatewayOpencodeModels,
  getActiveAiGatewayPiModelsPath,
  getActiveAiGatewayRouting,
  setActiveAiGatewayRouting,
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
  setActiveAiGatewayRouting(undefined);
});

describe('active AI Gateway routing', () => {
  it('copies only baseUrl, the Pi models path, and the OpenCode models', () => {
    const routing = { baseUrl: 'http://127.0.0.1:4567', token: 'legacy-token' } as unknown as
      HarnessGatewayRouting | undefined;
    setActiveAiGatewayRouting(routing, '/tmp/pi-models.json', [MODEL]);
    const active = getActiveAiGatewayRouting();
    expect(active).toEqual({ baseUrl: 'http://127.0.0.1:4567' });
    expect(active).not.toHaveProperty('token');
    expect(getActiveAiGatewayPiModelsPath()).toBe('/tmp/pi-models.json');
    expect(getActiveAiGatewayOpencodeModels()).toEqual([MODEL]);
  });

  it('omits the Pi path when not supplied and clears all state on undefined', () => {
    setActiveAiGatewayRouting({ baseUrl: 'http://127.0.0.1:4567' }, undefined, [MODEL]);
    expect(getActiveAiGatewayRouting()).toEqual({ baseUrl: 'http://127.0.0.1:4567' });
    expect(getActiveAiGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAiGatewayOpencodeModels()).toEqual([MODEL]);

    setActiveAiGatewayRouting(undefined);
    expect(getActiveAiGatewayRouting()).toBeUndefined();
    expect(getActiveAiGatewayPiModelsPath()).toBeUndefined();
    expect(getActiveAiGatewayOpencodeModels()).toEqual([]);
  });
});
