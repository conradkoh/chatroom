import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useHarnessConfig } from './useHarnessConfig';
import type { HarnessOption } from './useHarnessConfig';

describe('useHarnessConfig model option labels', () => {
  it('formats raw Claude names without changing selected keys or friendly names', () => {
    const harnesses: HarnessOption[] = [
      {
        name: 'claude-sdk',
        displayName: 'Claude (SDK)',
        agents: [{ name: 'builder', mode: 'primary' }],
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
          {
            providerID: 'openai',
            name: 'OpenAI',
            models: [{ modelID: 'gpt-4o', name: 'GPT-4o' }],
          },
        ],
      },
    ];
    const { result } = renderHook(() => useHarnessConfig({ harnesses, harnessName: 'claude-sdk' }));

    expect(result.current.modelOptions).toEqual([
      { value: 'anthropic::claude-opus-5-5', label: 'Anthropic · Claude Opus 5.5' },
      {
        value: 'anthropic::claude-haiku-5-5[effort=xhigh]',
        label: 'Anthropic · Claude Haiku 5.5 [effort=xhigh]',
      },
      { value: 'openai::gpt-4o', label: 'OpenAI · GPT-4o' },
    ]);

    act(() => {
      result.current.setSelectedModel('anthropic::claude-haiku-5-5[effort=xhigh]');
    });

    expect(result.current.resolvedModel).toBe('anthropic::claude-haiku-5-5[effort=xhigh]');
  });
});

describe('useHarnessConfig gateway provider labels', () => {
  const gatewayReadyHarnesses: HarnessOption[] = [
    {
      name: 'opencode-sdk',
      displayName: 'OpenCode (SDK)',
      agents: [{ name: 'builder', mode: 'primary' }],
      providers: [
        {
          providerID: 'opencode-go',
          name: 'OpenCode Go',
          models: [
            { modelID: 'deepseek-v4.1-flash[variant=max]', name: 'Deepseek V4.1 Flash (max)' },
          ],
        },
        {
          providerID: 'chatroom-local-ai-gateway',
          name: 'Chatroom Local AI Gateway',
          models: [
            { modelID: 'deepseek-v4.1-flash[variant=max]', name: 'Deepseek V4.1 Flash (max)' },
          ],
        },
      ],
    },
  ];

  it('labels direct and gateway options distinctly while keeping model labels and variants', () => {
    const { result } = renderHook(() =>
      useHarnessConfig({ harnesses: gatewayReadyHarnesses, harnessName: 'opencode-sdk' })
    );

    expect(result.current.modelOptions).toEqual([
      {
        value: 'opencode-go::deepseek-v4.1-flash[variant=max]',
        label: 'opencode-go · direct · Deepseek V4.1 Flash (max)',
      },
      {
        value: 'chatroom-local-ai-gateway::deepseek-v4.1-flash[variant=max]',
        label: 'chatroom-local-ai-gateway · Deepseek V4.1 Flash (max)',
      },
    ]);
  });

  it('preserves a saved gateway model absent from modelOptions instead of falling back', () => {
    const directOnly: HarnessOption[] = [
      {
        name: 'opencode-sdk',
        displayName: 'OpenCode (SDK)',
        agents: [{ name: 'builder', mode: 'primary' }],
        providers: [
          {
            providerID: 'opencode-go',
            name: 'OpenCode Go',
            models: [{ modelID: 'deepseek-v4.1-flash', name: 'Deepseek V4.1 Flash' }],
          },
        ],
      },
    ];
    const { result } = renderHook(() =>
      useHarnessConfig({
        harnesses: directOnly,
        harnessName: 'opencode-sdk',
        initial: {
          model: { providerID: 'chatroom-local-ai-gateway', modelID: 'deepseek-v4.1-flash' },
        },
      })
    );

    expect(result.current.modelOptions.map((option) => option.value)).toEqual([
      'opencode-go::deepseek-v4.1-flash',
    ]);
    expect(result.current.resolvedModel).toBe('chatroom-local-ai-gateway::deepseek-v4.1-flash');
  });

  it('changes resolvedModel when a direct model is explicitly selected', () => {
    const { result } = renderHook(() =>
      useHarnessConfig({
        harnesses: gatewayReadyHarnesses,
        harnessName: 'opencode-sdk',
        initial: {
          model: { providerID: 'chatroom-local-ai-gateway', modelID: 'deepseek-v4.1-flash' },
        },
      })
    );

    act(() => {
      result.current.setSelectedModel('opencode-go::deepseek-v4.1-flash[variant=max]');
    });

    expect(result.current.resolvedModel).toBe('opencode-go::deepseek-v4.1-flash[variant=max]');
  });
});
