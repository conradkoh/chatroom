import { describe, expect, it } from 'vitest';

import {
  getGatewayModelAvailability,
  getGatewayUnavailableMessage,
  getProviderPathLabel,
  isLocalGatewayModel,
} from './modelProviders';

describe('getProviderPathLabel', () => {
  it('labels the direct and gateway providers and falls back to the provider name', () => {
    expect(getProviderPathLabel('opencode-go', 'OpenCode Go')).toBe('opencode-go · direct');
    expect(getProviderPathLabel('chatroom-local-ai-gateway', 'Chatroom Local AI Gateway')).toBe(
      'chatroom-local-ai-gateway'
    );
    expect(getProviderPathLabel('anthropic', 'Anthropic')).toBe('Anthropic');
  });
});

describe('isLocalGatewayModel', () => {
  it('matches gateway provider keys in flat and harness formats', () => {
    expect(isLocalGatewayModel('chatroom-local-ai-gateway/deepseek-v4.1-flash')).toBe(true);
    expect(
      isLocalGatewayModel('chatroom-local-ai-gateway::deepseek-v4.1-flash[thinking=high]')
    ).toBe(true);
    expect(isLocalGatewayModel('chatroom-local-ai-gateway')).toBe(true);
  });

  it('rejects direct and other provider-prefixed values', () => {
    expect(isLocalGatewayModel('opencode-go/deepseek-v4.1-flash')).toBe(false);
    expect(isLocalGatewayModel('chatroom-local-ai-gateway-extra/deepseek-v4.1-flash')).toBe(false);
    expect(isLocalGatewayModel('')).toBe(false);
    expect(isLocalGatewayModel(null)).toBe(false);
    expect(isLocalGatewayModel(undefined)).toBe(false);
  });
});

describe('getGatewayModelAvailability', () => {
  const gateway = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';

  it('reports loading while the catalog resolves, even against an empty list', () => {
    expect(getGatewayModelAvailability(gateway, [], true)).toBe('loading');
    expect(getGatewayModelAvailability(gateway, ['opencode-go/deepseek-v4.1-flash'], true)).toBe(
      'loading'
    );
  });

  it('reports unavailable only after a settled catalog omits the gateway model', () => {
    expect(getGatewayModelAvailability(gateway, ['opencode-go/deepseek-v4.1-flash'], false)).toBe(
      'unavailable'
    );
  });

  it('reports available when the settled catalog includes the gateway model', () => {
    expect(getGatewayModelAvailability(gateway, [gateway], false)).toBe('available');
  });

  it('ignores non-gateway and empty model values', () => {
    expect(getGatewayModelAvailability('opencode-go/deepseek-v4.1-flash', [], false)).toBe(
      'not-gateway'
    );
    expect(getGatewayModelAvailability(null, [], false)).toBe('not-gateway');
    expect(getGatewayModelAvailability('', [], false)).toBe('not-gateway');
  });
});

describe('getGatewayUnavailableMessage', () => {
  it('names the model and both recovery paths', () => {
    expect(getGatewayUnavailableMessage('chatroom-local-ai-gateway/gpt-5-mini')).toBe(
      'AI Gateway is not available for chatroom-local-ai-gateway/gpt-5-mini. Open the AI Gateway app to check its status, or choose an opencode-go model.'
    );
  });
});
