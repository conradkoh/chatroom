import { describe, expect, it } from 'vitest';

import {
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

describe('getGatewayUnavailableMessage', () => {
  it('names the model and both recovery paths', () => {
    expect(getGatewayUnavailableMessage('chatroom-local-ai-gateway/gpt-5-mini')).toBe(
      'AI Gateway is not available for chatroom-local-ai-gateway/gpt-5-mini. Open the AI Gateway app to check its status, or choose an opencode-go model.'
    );
  });
});
