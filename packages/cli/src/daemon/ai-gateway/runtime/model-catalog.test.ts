import { describe, expect, it } from 'vitest';

import {
  GATEWAY_PROVIDER_ID,
  groupOpencodeGoModels,
  toGatewayModelId,
  toPrecedenceModelId,
} from './model-catalog.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';

function rawModel(overrides: Partial<OpencodeProviderModel>): OpencodeProviderModel {
  return {
    id: 'deepseek-v4.1-flash',
    modelID: 'deepseek-v4.1-flash',
    providerID: 'opencode-go',
    name: 'DeepSeek V4.1 Flash',
    ...overrides,
  };
}

describe('groupOpencodeGoModels', () => {
  it('groups raw opencode-go definitions by base model with gateway-prefixed variants', () => {
    const groups = groupOpencodeGoModels([
      rawModel({ variants: [{ id: 'default' }, { id: 'max' }] }),
      rawModel({ providerID: 'openai', id: 'gpt-4o', modelID: 'gpt-4o' }),
      rawModel({ id: 'disabled', modelID: 'disabled', enabled: false }),
      rawModel({ id: 'image-model', modelID: 'image-model', type: 'image' }),
      rawModel({ id: 'gpt-5.6-luna', modelID: 'gpt-5.6-luna', variants: [] }),
    ]);

    expect(groups).toEqual([
      {
        baseModel: 'deepseek-v4.1-flash',
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        variants: [
          'chatroom-local-ai-gateway/deepseek-v4.1-flash',
          'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
        ],
      },
      {
        baseModel: 'gpt-5.6-luna',
        model: 'chatroom-local-ai-gateway/gpt-5.6-luna',
        variants: ['chatroom-local-ai-gateway/gpt-5.6-luna'],
      },
    ]);
  });

  it('merges variants from multiple raw entries for the same base model without duplicates', () => {
    const groups = groupOpencodeGoModels([
      rawModel({ variants: [{ id: 'max' }] }),
      rawModel({ variants: [{ id: 'high' }, { id: 'max' }] }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.variants).toEqual([
      'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=high]',
    ]);
  });

  it('uses the raw model modelID when it differs from id', () => {
    const groups = groupOpencodeGoModels([rawModel({ id: 'entry-id', modelID: 'wire-model' })]);
    expect(groups).toEqual([
      {
        baseModel: 'wire-model',
        model: 'chatroom-local-ai-gateway/wire-model',
        variants: ['chatroom-local-ai-gateway/wire-model'],
      },
    ]);
  });
});

describe('gateway model id helpers', () => {
  it('uses the fixed provider id and model format', () => {
    expect(GATEWAY_PROVIDER_ID).toBe('chatroom-local-ai-gateway');
    expect(toGatewayModelId('deepseek-v4.1-flash')).toBe(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash'
    );
  });

  it('normalizes base, prefixed, and variant inputs to the stored base model key', () => {
    expect(toPrecedenceModelId('deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash');
    expect(toPrecedenceModelId('  deepseek-v4.1-flash  ')).toBe('deepseek-v4.1-flash');
    expect(toPrecedenceModelId('chatroom-local-ai-gateway/deepseek-v4.1-flash')).toBe(
      'deepseek-v4.1-flash'
    );
    expect(toPrecedenceModelId('Chatroom-Local-AI-Gateway/deepseek-v4.1-flash')).toBe(
      'deepseek-v4.1-flash'
    );
    expect(toPrecedenceModelId('chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]')).toBe(
      'deepseek-v4.1-flash'
    );
    expect(toPrecedenceModelId('deepseek-v4.1-flash[variant=max]')).toBe('deepseek-v4.1-flash');
    expect(toPrecedenceModelId('   ')).toBe('');
  });
});
