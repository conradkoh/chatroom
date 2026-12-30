import { EventEmitter } from 'node:events';

import type { ModelInfo } from '@opencode/client';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import {
  expandGatewayProviderCatalog,
  expandOpencodeModelVariants,
  expandOpencodeProviderCatalog,
  fetchOpencodeRawModelCatalog,
  opencodeModelDisplayName,
} from './opencode-model-catalog.js';

const mockModelList = vi.fn();

vi.mock('@opencode/client', () => ({
  OpenCode: {
    make: vi.fn(() => ({
      location: { get: vi.fn(async () => ({})) },
      model: { list: mockModelList },
    })),
  },
}));

vi.mock('./ensure-location.js', () => ({
  ensureLocation: vi.fn(async () => undefined),
}));

vi.mock('./parse-listening-url.js', () => ({
  waitForListeningUrl: vi.fn(async () => ({ url: 'http://127.0.0.1:12345' })),
  serverAuthHeaders: vi.fn(() => undefined),
}));

function model(partial: {
  providerID: string;
  modelID: string;
  name?: string;
  enabled?: boolean;
  variants?: { id: string; settings?: unknown }[];
}): ModelInfo {
  return {
    id: partial.modelID,
    modelID: partial.modelID,
    providerID: partial.providerID,
    name: partial.name ?? partial.modelID,
    variants: partial.variants ?? [],
    enabled: partial.enabled ?? true,
  } as unknown as ModelInfo;
}

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.pid = 4321;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function fakeDeps() {
  return {
    spawn: vi.fn(() => fakeChild() as never),
    kill: vi.fn((pid: number): boolean => {
      if (pid > 0) throw new Error('ESRCH');
      return true;
    }),
  };
}

beforeEach(() => {
  mockModelList.mockReset();
});

describe('expandOpencodeModelVariants', () => {
  it('returns the base model when variants are absent', () => {
    expect(expandOpencodeModelVariants('gpt-5.6-luna')).toEqual(['gpt-5.6-luna']);
  });

  it('keeps the base model first and encodes meaningful variants', () => {
    expect(expandOpencodeModelVariants('gpt-5.6-luna', [{ id: 'max' }, { id: 'default' }])).toEqual(
      ['gpt-5.6-luna', 'gpt-5.6-luna[variant=max]']
    );
  });

  it('treats "none" as the unparameterized model', () => {
    expect(expandOpencodeModelVariants('gpt-5.6-luna', [{ id: 'none' }, { id: 'high' }])).toEqual([
      'gpt-5.6-luna',
      'gpt-5.6-luna[variant=high]',
    ]);
  });
});

describe('expandOpencodeProviderCatalog', () => {
  it('prefixes providers, expands variants, skips disabled models, and deduplicates', () => {
    expect(
      expandOpencodeProviderCatalog([
        model({
          providerID: 'openai',
          modelID: 'gpt-5.6-luna',
          name: 'GPT 5.6 Luna',
          variants: [{ id: 'default' }, { id: 'max' }],
        }),
        model({ providerID: 'openai', modelID: 'other', name: 'Other' }),
        model({
          providerID: 'openai',
          modelID: 'disabled-model',
          name: 'Disabled',
          enabled: false,
          variants: [{ id: 'high' }],
        }),
      ])
    ).toEqual(['openai/gpt-5.6-luna', 'openai/gpt-5.6-luna[variant=max]', 'openai/other']);
  });
});

describe('expandGatewayProviderCatalog', () => {
  it('mirrors opencode-go models and variants with the gateway provider prefix', () => {
    const raw = [
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
        variants: [{ id: 'default' }, { id: 'max' }],
      },
      { id: 'gpt-4o', modelID: 'gpt-4o', providerID: 'openai', name: 'GPT-4o' },
      {
        id: 'disabled-model',
        modelID: 'disabled-model',
        providerID: 'opencode-go',
        name: 'Disabled',
        enabled: false,
      },
      {
        id: 'image-model',
        modelID: 'image-model',
        providerID: 'opencode-go',
        name: 'Image',
        type: 'image',
      },
      {
        id: ' padded-model ',
        modelID: ' padded-model ',
        providerID: 'opencode-go',
        name: 'Padded',
      },
    ];
    expect(expandGatewayProviderCatalog(raw)).toEqual([
      'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
      'chatroom-local-ai-gateway/padded-model',
    ]);
  });
});

describe('fetchOpencodeRawModelCatalog', () => {
  it('keeps enabled chat models for opencode-go with their raw fields', async () => {
    const deepseek = {
      id: 'deepseek-v4.1-flash',
      modelID: 'deepseek-v4.1-flash',
      providerID: 'opencode-go',
      name: 'DeepSeek V4.1 Flash',
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'https://upstream.example' },
      variants: [{ id: 'max', settings: { reasoningEffort: 'max' } }],
      capabilities: { reasoning: true },
      compatibility: { supportsUsageInStreaming: true },
      limit: { context: 128000, output: 16384 },
      type: 'chat',
      enabled: true,
    } as unknown as ModelInfo;
    mockModelList.mockResolvedValue({
      data: [
        deepseek,
        model({ providerID: 'openai', modelID: 'gpt-4o', name: 'GPT-4o' }),
        model({ providerID: 'opencode-go', modelID: 'disabled', enabled: false }),
        {
          ...model({ providerID: 'opencode-go', modelID: 'image-model' }),
          type: 'image',
        },
      ],
    });

    const raw = await fetchOpencodeRawModelCatalog(fakeDeps(), '/work');

    expect(raw).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: 'https://upstream.example' },
        variants: [{ id: 'max', settings: { reasoningEffort: 'max' } }],
        capabilities: { reasoning: true },
        compatibility: { supportsUsageInStreaming: true },
        limit: { context: 128000, output: 16384 },
        type: 'chat',
        enabled: true,
      },
    ]);
    expect(expandOpencodeProviderCatalog(raw)).toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[variant=max]',
    ]);
    expect(expandGatewayProviderCatalog(raw)).toEqual([
      'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
    ]);
  });

  it('returns an empty list when the serve catalog fails', async () => {
    mockModelList.mockRejectedValue(new Error('catalog down'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(fetchOpencodeRawModelCatalog(fakeDeps(), '/work')).resolves.toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('opencodeModelDisplayName', () => {
  it('adds the variant tag to the base display name', () => {
    const m = { name: 'GPT 5.6 Luna' };
    expect(opencodeModelDisplayName(m, 'gpt-5.6-luna[variant=max]')).toBe('GPT 5.6 Luna (max)');
    expect(opencodeModelDisplayName(m, 'gpt-5.6-luna')).toBe('GPT 5.6 Luna');
  });
});
