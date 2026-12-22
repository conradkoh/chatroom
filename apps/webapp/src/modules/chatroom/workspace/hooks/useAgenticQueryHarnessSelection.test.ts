import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgenticQueryHarnessSelection } from './useAgenticQueryHarnessSelection';

import type { SearchConfigEntry } from '@/modules/chatroom/features/search-config/types/searchConfig';

let mockCapabilities:
  | {
      machineId: string | null;
      harnesses: {
        name: string;
        providers: {
          providerID: string;
          name: string;
          models: { modelID: string; name: string }[];
        }[];
      }[];
    }
  | undefined = {
  machineId: null,
  harnesses: [],
};

const mockGetLastUsed = vi.fn((): SearchConfigEntry | null => null);
const mockRecordUsage = vi.fn();

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (_api: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    return mockCapabilities;
  },
  useSessionMutation: () => vi.fn(),
}));

vi.mock('@/modules/chatroom/components/model-selection', () => ({
  ...vi.importActual('@/modules/chatroom/components/model-selection'),
  useMachineModelFilter: () => ({
    isHidden: undefined,
    setFilter: vi.fn(),
  }),
}));

vi.mock('@/modules/chatroom/features/search-config/hooks/useSearchConfigUsage', () => ({
  useSearchConfigUsage: () => ({
    getAllUsage: vi.fn(() => new Map()),
    getLastUsed: mockGetLastUsed,
    recordUsage: mockRecordUsage,
    clearUsage: vi.fn(),
  }),
}));

vi.mock('@/modules/chatroom/features/search-config/hooks/useSearchConfigFavorites', () => ({
  useSearchConfigFavorites: () => ({
    favorites: [],
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    moveFavorite: vi.fn(),
    isFavorite: () => false,
    isLoading: false,
  }),
}));

describe('useAgenticQueryHarnessSelection', () => {
  beforeEach(() => {
    localStorage.clear();
    mockGetLastUsed.mockReturnValue(null);
    mockRecordUsage.mockReset();
    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'opencode-sdk',
          providers: [
            {
              providerID: 'openai',
              name: 'OpenAI',
              models: [{ modelID: 'gpt-4o', name: 'GPT-4o' }],
            },
            {
              providerID: 'opencode',
              name: 'OpenCode Zen',
              models: [{ modelID: 'big-pickle', name: 'Big Pickle' }],
            },
          ],
        },
      ],
    };
  });

  it('returns harness and model selection ready for submit', async () => {
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    expect(result.current.harnessName).toBe('opencode-sdk');
    expect(result.current.toSubmitSelection()).toEqual({
      harnessName: 'opencode-sdk',
      model: { providerID: 'openai', modelID: 'gpt-4o' },
    });
  });

  it('persists selection per machine in localStorage', async () => {
    const { result, rerender } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    rerender();

    // Should be stored under machine key, not workspace key
    const stored = JSON.parse(localStorage.getItem('agentic-query-harness:machine-1') ?? '{}');
    expect(stored.harnessName).toBe('opencode-sdk');
    expect(stored.modelKey).toBe('openai::gpt-4o');

    // Workspace key should not exist
    expect(localStorage.getItem('agentic-query-harness:ws-1')).toBeNull();
  });

  it('restores selection for different workspace on same machine', async () => {
    localStorage.setItem(
      'agentic-query-harness:machine-1',
      JSON.stringify({ harnessName: 'opencode-sdk', modelKey: 'openai::gpt-4o' })
    );

    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-2'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    expect(result.current.harnessName).toBe('opencode-sdk');
    expect(result.current.selectedModel).toBe('openai::gpt-4o');
  });

  it('migrates legacy workspace key once on first use', async () => {
    // Set legacy data
    localStorage.setItem(
      'agentic-query-harness:ws-legacy',
      JSON.stringify({ harnessName: 'opencode-sdk', modelKey: 'openai::gpt-4o' })
    );

    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-legacy'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    // Legacy key migrated to machine-scoped key
    const stored = JSON.parse(localStorage.getItem('agentic-query-harness:machine-1') ?? '{}');
    expect(stored.harnessName).toBe('opencode-sdk');
  });

  it('records usage when selection resolves', async () => {
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    expect(mockRecordUsage).toHaveBeenCalledWith({
      harnessName: 'opencode-sdk',
      modelKey: 'openai::gpt-4o',
    });
  });

  it('prefers persisted UI selection over last-used search config on init', async () => {
    localStorage.setItem(
      'agentic-query-harness:machine-1',
      JSON.stringify({ harnessName: 'opencode-sdk', modelKey: 'opencode::big-pickle' })
    );
    mockGetLastUsed.mockReturnValue({
      harnessName: 'opencode-sdk',
      modelKey: 'openai::gpt-4o',
    });

    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectedModel).toBe('opencode::big-pickle');
    });

    expect(result.current.harnessName).toBe('opencode-sdk');
  });

  it('persists selection changes before a search is submitted', async () => {
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    act(() => {
      result.current.applyConfig({
        harnessName: 'opencode-sdk',
        modelKey: 'opencode::big-pickle',
      });
    });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('agentic-query-harness:machine-1') ?? '{}');
      expect(stored.modelKey).toBe('opencode::big-pickle');
    });

    const { result: freshResult } = renderHook(() => useAgenticQueryHarnessSelection('ws-2'));

    await waitFor(() => {
      expect(freshResult.current.selectedModel).toBe('opencode::big-pickle');
    });
  });

  it('falls back to last-used search config when no persisted selection exists', async () => {
    mockGetLastUsed.mockReturnValue({
      harnessName: 'opencode-sdk',
      modelKey: 'opencode::big-pickle',
    });

    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectedModel).toBe('opencode::big-pickle');
    });
  });

  it('returns favorites, currentEntry, and machineId', async () => {
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.selectionReady).toBe(true);
    });

    expect(result.current.machineId).toBe('machine-1');
    expect(result.current.favorites).toEqual([]);
    expect(result.current.currentEntry).toEqual({
      harnessName: 'opencode-sdk',
      modelKey: 'openai::gpt-4o',
    });
    expect(typeof result.current.applyConfig).toBe('function');
    expect(typeof result.current.isFavorite).toBe('function');
  });

  it('formats raw Claude names but submits and records the original model key', async () => {
    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'claude-sdk',
          providers: [
            {
              providerID: 'anthropic',
              name: 'Anthropic',
              models: [
                { modelID: 'claude-opus-5-5', name: 'anthropic/claude-opus-5-5' },
                {
                  modelID: 'claude-haiku-5-5[effort=xhigh]',
                  name: 'anthropic/claude-haiku-5-5[effort=xhigh]',
                },
              ],
            },
          ],
        },
      ],
    };
    localStorage.setItem(
      'agentic-query-harness:machine-1',
      JSON.stringify({ harnessName: 'claude-sdk', modelKey: 'anthropic::claude-opus-5-5' })
    );

    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));

    await waitFor(() => {
      expect(result.current.harnessName).toBe('claude-sdk');
      expect(result.current.selectionReady).toBe(true);
    });

    expect(result.current.modelOptions).toEqual([
      { value: 'anthropic::claude-opus-5-5', label: 'Anthropic · Claude Opus 5.5' },
      {
        value: 'anthropic::claude-haiku-5-5[effort=xhigh]',
        label: 'Anthropic · Claude Haiku 5.5 [effort=xhigh]',
      },
    ]);

    act(() => {
      result.current.setSelectedModel('anthropic::claude-haiku-5-5[effort=xhigh]');
    });

    expect(result.current.toSubmitSelection()).toEqual({
      harnessName: 'claude-sdk',
      model: { providerID: 'anthropic', modelID: 'claude-haiku-5-5[effort=xhigh]' },
    });
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('agentic-query-harness:machine-1') ?? '{}');
      expect(stored.modelKey).toBe('anthropic::claude-haiku-5-5[effort=xhigh]');
    });
    expect(mockRecordUsage).toHaveBeenLastCalledWith({
      harnessName: 'claude-sdk',
      modelKey: 'anthropic::claude-haiku-5-5[effort=xhigh]',
    });
  });

  it('returns the full five-harness catalog while capabilities are loading', () => {
    mockCapabilities = undefined;
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.harnesses.map((h) => h.name)).toEqual([
      'pi-sdk',
      'cursor-sdk',
      'opencode-sdk',
      'claude-sdk',
      'deepseek-sdk',
    ]);
    expect(result.current.harnessName).toBe('opencode-sdk');
  });

  it('lists only deepseek-sdk when reported with its direct and gateway providers', async () => {
    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'deepseek-sdk',
          providers: [
            {
              providerID: 'deepseek-official',
              name: 'DeepSeek',
              models: [
                { modelID: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
                {
                  modelID: 'deepseek-flash[thinking=high]',
                  name: 'DeepSeek-V4.1-Flash [thinking=high]',
                },
              ],
            },
            {
              providerID: 'chatroom-local-ai-gateway',
              name: 'Chatroom Local AI Gateway',
              models: [
                {
                  modelID: 'deepseek-v4.1-flash[thinking=high]',
                  name: 'DeepSeek V4.1 Flash [thinking=high]',
                },
              ],
            },
          ],
        },
      ],
    };
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    await waitFor(() => expect(result.current.selectionReady).toBe(true));

    expect(result.current.harnesses.map((h) => [h.name, h.displayName])).toEqual([
      ['deepseek-sdk', 'DeepSeek (SDK)'],
    ]);
    expect(result.current.harnessName).toBe('deepseek-sdk');
    expect(result.current.modelOptions).toEqual([
      {
        value: 'deepseek-official::deepseek-flash',
        label: 'DeepSeek · DeepSeek-V4.1-Flash',
      },
      {
        value: 'deepseek-official::deepseek-flash[thinking=high]',
        label: 'DeepSeek · DeepSeek-V4.1-Flash [thinking=high]',
      },
      {
        value: 'chatroom-local-ai-gateway::deepseek-v4.1-flash[thinking=high]',
        label: 'chatroom-local-ai-gateway · Deepseek V4.1 Flash [thinking=high]',
      },
    ]);
  });

  it('preserves a saved DeepSeek gateway selection that is absent from the provider list', async () => {
    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'deepseek-sdk',
          providers: [
            {
              providerID: 'deepseek-official',
              name: 'DeepSeek',
              models: [{ modelID: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }],
            },
          ],
        },
      ],
    };
    localStorage.setItem(
      'agentic-query-harness:machine-1',
      JSON.stringify({
        harnessName: 'deepseek-sdk',
        modelKey: 'chatroom-local-ai-gateway::deepseek-v4.1-flash[thinking=high]',
      })
    );
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    await waitFor(() => expect(result.current.selectionReady).toBe(true));

    expect(result.current.selectedModel).toBe(
      'chatroom-local-ai-gateway::deepseek-v4.1-flash[thinking=high]'
    );
    expect(result.current.toSubmitSelection()).toEqual({
      harnessName: 'deepseek-sdk',
      model: {
        providerID: 'chatroom-local-ai-gateway',
        modelID: 'deepseek-v4.1-flash[thinking=high]',
      },
    });
  });

  it('omits deepseek-sdk when the resolved capabilities do not report it', async () => {
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    await waitFor(() => expect(result.current.selectionReady).toBe(true));
    expect(result.current.harnesses.map((h) => h.name)).toEqual(['opencode-sdk']);
    expect(result.current.harnesses.some((h) => h.name === 'deepseek-sdk')).toBe(false);
  });

  it('is not selection-ready when the resolved capabilities report no harnesses', async () => {
    mockCapabilities = { machineId: 'machine-1', harnesses: [] };
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.harnesses).toEqual([]);
    expect(result.current.selectionReady).toBe(false);
  });

  it('uses canonical labels for both gateway paths and preserves saved gateway selections', async () => {
    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'opencode-sdk',
          providers: [
            {
              providerID: 'opencode-go',
              name: 'OpenCode Go',
              models: [{ modelID: 'deepseek-v4.1-flash', name: 'Deepseek V4.1 Flash' }],
            },
            {
              providerID: 'chatroom-local-ai-gateway',
              name: 'Chatroom Local AI Gateway',
              models: [{ modelID: 'deepseek-v4.1-flash', name: 'Deepseek V4.1 Flash' }],
            },
          ],
        },
      ],
    };
    const { result } = renderHook(() => useAgenticQueryHarnessSelection('ws-1'));
    await waitFor(() => expect(result.current.selectionReady).toBe(true));

    expect(result.current.modelOptions.map((option) => option.label)).toEqual([
      'opencode-go · direct · Deepseek V4.1 Flash',
      'chatroom-local-ai-gateway · Deepseek V4.1 Flash',
    ]);

    mockCapabilities = {
      machineId: 'machine-1',
      harnesses: [
        {
          name: 'opencode-sdk',
          providers: [
            {
              providerID: 'opencode-go',
              name: 'OpenCode Go',
              models: [{ modelID: 'deepseek-v4.1-flash', name: 'Deepseek V4.1 Flash' }],
            },
          ],
        },
      ],
    };
    localStorage.setItem(
      'agentic-query-harness:machine-1',
      JSON.stringify({
        harnessName: 'opencode-sdk',
        modelKey: 'chatroom-local-ai-gateway::deepseek-v4.1-flash',
      })
    );
    const { result: saved } = renderHook(() => useAgenticQueryHarnessSelection('ws-2'));
    await waitFor(() => expect(saved.current.selectionReady).toBe(true));

    expect(saved.current.toSubmitSelection()).toEqual({
      harnessName: 'opencode-sdk',
      model: { providerID: 'chatroom-local-ai-gateway', modelID: 'deepseek-v4.1-flash' },
    });
    expect(mockRecordUsage).toHaveBeenLastCalledWith({
      harnessName: 'opencode-sdk',
      modelKey: 'chatroom-local-ai-gateway::deepseek-v4.1-flash',
    });
  });
});
