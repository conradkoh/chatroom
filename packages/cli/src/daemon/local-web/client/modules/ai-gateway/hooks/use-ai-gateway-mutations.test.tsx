// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiGatewayQueryKeys } from '../query-keys';
import type { ModelsResult } from '../schemas';
import { useAIGatewayMutations } from './use-ai-gateway-mutations';

const api = vi.hoisted(() => ({
  applyAIGatewayPrecedence: vi.fn(),
  checkAIGatewayConnectionKey: vi.fn(),
  createAIGatewayConnection: vi.fn(),
  deleteAIGatewayConnection: vi.fn(),
  renameAIGatewayConnection: vi.fn(),
  replaceAIGatewayConnectionKey: vi.fn(),
  setAIGatewayConnectionEnabled: vi.fn(),
  setAIGatewayPrecedence: vi.fn(),
}));

vi.mock('../api', () => api);

const initialModels: ModelsResult = {
  models: [
    {
      baseModel: 'deepseek-v4.1-flash',
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      variants: ['chatroom-local-ai-gateway/deepseek-v4.1-flash'],
      connectionIds: ['c1', 'c2'],
    },
    {
      baseModel: 'gpt-5-mini',
      model: 'chatroom-local-ai-gateway/gpt-5-mini',
      variants: ['chatroom-local-ai-gateway/gpt-5-mini'],
      connectionIds: ['c3'],
    },
    {
      baseModel: 'qwen-3',
      model: 'chatroom-local-ai-gateway/qwen-3',
      variants: ['chatroom-local-ai-gateway/qwen-3'],
      connectionIds: [],
    },
    {
      baseModel: 'mistral-small',
      model: 'chatroom-local-ai-gateway/mistral-small',
      variants: ['chatroom-local-ai-gateway/mistral-small'],
      connectionIds: ['c4'],
    },
  ],
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

afterEach(() => {
  cleanup();
});

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData<ModelsResult>(aiGatewayQueryKeys.models, initialModels);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useAIGatewayMutations(), { wrapper });
  return { queryClient, result };
}

describe('useAIGatewayMutations.applyPrecedence', () => {
  it('calls the atomic apply event once and updates only returned targets in the models cache', async () => {
    api.applyAIGatewayPrecedence.mockResolvedValue({
      ok: true,
      data: {
        sourceBaseModel: 'deepseek-v4.1-flash',
        updatedBaseModels: ['gpt-5-mini', 'qwen-3'],
      },
    });
    const { queryClient, result } = setup();
    const input = {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: ['c1', 'c2'],
      targetBaseModels: ['gpt-5-mini', 'qwen-3', 'mistral-small'],
    };

    let ack: unknown;
    await act(async () => {
      ack = await result.current.applyPrecedence(input);
    });

    expect(ack).toEqual({
      ok: true,
      data: {
        sourceBaseModel: 'deepseek-v4.1-flash',
        updatedBaseModels: ['gpt-5-mini', 'qwen-3'],
      },
    });
    expect(api.applyAIGatewayPrecedence).toHaveBeenCalledTimes(1);
    expect(api.applyAIGatewayPrecedence).toHaveBeenCalledWith(input);
    expect(api.setAIGatewayPrecedence).not.toHaveBeenCalled();
    const cached = queryClient.getQueryData<ModelsResult>(aiGatewayQueryKeys.models);
    expect(cached?.models.map((model) => [model.baseModel, model.connectionIds])).toEqual([
      ['deepseek-v4.1-flash', ['c1', 'c2']],
      ['gpt-5-mini', ['c1', 'c2']],
      ['qwen-3', ['c1', 'c2']],
      ['mistral-small', ['c4']],
    ]);
  });

  it('leaves the models cache unchanged on failure and returns the error ack', async () => {
    const error = { code: 'internal_error', message: 'Store locked' };
    api.applyAIGatewayPrecedence.mockResolvedValue({ ok: false, error });
    const { queryClient, result } = setup();

    let ack: unknown;
    await act(async () => {
      ack = await result.current.applyPrecedence({
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: ['c1', 'c2'],
        targetBaseModels: ['gpt-5-mini'],
      });
    });

    expect(ack).toEqual({ ok: false, error });
    expect(api.setAIGatewayPrecedence).not.toHaveBeenCalled();
    expect(queryClient.getQueryData<ModelsResult>(aiGatewayQueryKeys.models)).toEqual(
      initialModels
    );
  });
});
