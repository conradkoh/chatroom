import { describe, expect, it } from 'vitest';

import {
  HARNESS_DISPLAY_NAMES,
  formatHarnessLabel,
  getHarnessDisplayName,
  getModelDisplayLabel,
  getCompactModelId,
  getCompactModelLabel,
  getHarnessModelKeyLabel,
  isCursorSdkHarness,
  isOpenCodeSdkHarness,
} from './machine';

/**
 * SDK harnesses the webapp presents. Retired CLI harnesses must not appear here.
 * When a new SDK harness is added, add it here and to HARNESS_DISPLAY_NAMES.
 */
const ALL_KNOWN_HARNESSES: string[] = [
  'opencode-sdk',
  'pi-sdk',
  'cursor-sdk',
  'claude-sdk',
  'codex-sdk',
  'antigravity-sdk',
  'deepseek-sdk',
];

describe('HARNESS_DISPLAY_NAMES', () => {
  it('has the exact harness → label map', () => {
    expect(HARNESS_DISPLAY_NAMES).toEqual({
      'opencode-sdk': 'OpenCode (SDK)',
      'pi-sdk': 'Pi (SDK)',
      'cursor-sdk': 'Cursor (SDK)',
      'claude-sdk': 'Claude (SDK)',
      'codex-sdk': 'Codex (SDK)',
      'antigravity-sdk': 'Antigravity (SDK)',
      'deepseek-sdk': 'DeepSeek (SDK)',
    });
  });

  it.each(ALL_KNOWN_HARNESSES)('should have a display name for the "%s" harness', (harness) => {
    const displayName = HARNESS_DISPLAY_NAMES[harness];
    expect(displayName).toBeDefined();
    expect(typeof displayName).toBe('string');
    expect(displayName.length).toBeGreaterThan(0);
  });

  it('presents only SDK harnesses', () => {
    expect(Object.keys(HARNESS_DISPLAY_NAMES).sort()).toEqual([...ALL_KNOWN_HARNESSES].sort());
  });

  it('should have display names for every known harness (completeness check)', () => {
    const displayNameKeys = Object.keys(HARNESS_DISPLAY_NAMES);
    for (const harness of ALL_KNOWN_HARNESSES) {
      expect(displayNameKeys).toContain(harness);
    }
  });
});

describe('formatHarnessLabel', () => {
  it('returns display name without version when version is absent', () => {
    expect(formatHarnessLabel('opencode-sdk')).toBe('OpenCode (SDK)');
  });

  it('appends version suffix when version is provided', () => {
    expect(formatHarnessLabel('opencode-sdk', { version: '1.17.18', major: 1 })).toBe(
      'OpenCode (SDK) v1.17.18'
    );
  });

  it('appends the SDK version for antigravity-sdk', () => {
    expect(formatHarnessLabel('antigravity-sdk', { version: '0.1.24', major: 0 })).toBe(
      'Antigravity (SDK) v0.1.24'
    );
  });

  it('appends the SDK version for deepseek-sdk', () => {
    expect(formatHarnessLabel('deepseek-sdk', { version: '0.3.0-rc.4', major: 0 })).toBe(
      'DeepSeek (SDK) v0.3.0-rc.4'
    );
  });
});

describe('getHarnessDisplayName', () => {
  it('returns known display name for registered harnesses', () => {
    expect(getHarnessDisplayName('opencode-sdk')).toBe('OpenCode (SDK)');
    expect(getHarnessDisplayName('pi-sdk')).toBe('Pi (SDK)');
    expect(getHarnessDisplayName('cursor-sdk')).toBe('Cursor (SDK)');
    expect(getHarnessDisplayName('claude-sdk')).toBe('Claude (SDK)');
    expect(getHarnessDisplayName('codex-sdk')).toBe('Codex (SDK)');
    expect(getHarnessDisplayName('antigravity-sdk')).toBe('Antigravity (SDK)');
    expect(getHarnessDisplayName('deepseek-sdk')).toBe('DeepSeek (SDK)');
  });

  it('returns title-cased fallback for unknown harnesses', () => {
    expect(getHarnessDisplayName('newharness')).toBe('Newharness');
  });
});

describe('isOpenCodeSdkHarness', () => {
  it('returns true only for opencode-sdk', () => {
    expect(isOpenCodeSdkHarness('opencode-sdk')).toBe(true);
    expect(isOpenCodeSdkHarness('legacy-harness')).toBe(false);
    expect(isOpenCodeSdkHarness('cursor-sdk')).toBe(false);
  });
});

describe('isCursorSdkHarness', () => {
  it('returns true only for cursor-sdk', () => {
    expect(isCursorSdkHarness('cursor-sdk')).toBe(true);
    expect(isCursorSdkHarness('legacy-harness')).toBe(false);
    expect(isCursorSdkHarness('opencode-sdk')).toBe(false);
  });
});

describe('getModelDisplayLabel', () => {
  it('shows Auto for cursor-sdk auto routing model', () => {
    expect(getModelDisplayLabel('auto')).toBe('Auto');
  });

  it('shows Auto for legacy default id until daemon refresh', () => {
    expect(getModelDisplayLabel('default')).toBe('Auto');
  });

  it('shows effort variant labels for claude models', () => {
    expect(getModelDisplayLabel('sonnet[effort=high]')).toBe('Sonnet [effort=high]');
    expect(getModelDisplayLabel('sonnet')).toBe('Sonnet');
    expect(getModelDisplayLabel('sonnet[effort=none]')).toBe('Sonnet [effort=none]');
  });

  it('shows reasoning variant labels for codex models', () => {
    expect(getModelDisplayLabel('gpt-5.6-terra')).toBe('Gpt 5.6 Terra');
    expect(getModelDisplayLabel('gpt-5.6-terra[reasoning=none]')).toBe(
      'Gpt 5.6 Terra [reasoning=none]'
    );
    expect(getModelDisplayLabel('gpt-5.6-terra[reasoning=high]')).toBe(
      'Gpt 5.6 Terra [reasoning=high]'
    );
  });

  it.each([
    ['anthropic/claude-opus-5-5', 'Anthropic / Claude Opus 5.5'],
    ['anthropic/claude-haiku-5-5', 'Anthropic / Claude Haiku 5.5'],
    ['anthropic/claude-sonnet-5-5', 'Anthropic / Claude Sonnet 5.5'],
    ['anthropic/claude-mythos-5-1', 'Anthropic / Claude Mythos 5.1'],
    ['anthropic/claude-fable-5-1', 'Anthropic / Claude Fable 5.1'],
    ['anthropic/claude-opus-4-8', 'Anthropic / Claude Opus 4.8'],
    ['anthropic/claude-sonnet-4-7', 'Anthropic / Claude Sonnet 4.7'],
    ['anthropic/claude-haiku-4-6', 'Anthropic / Claude Haiku 4.6'],
    ['anthropic/claude-opus-4-5', 'Anthropic / Claude Opus 4.5'],
    ['anthropic/claude-3-5-sonnet', 'Anthropic / Claude 3.5 Sonnet'],
    ['google/gemini-2-5-pro', 'Google / Gemini 2.5 Pro'],
    ['deepseek-v3-2', 'Deepseek V3.2'],
    ['llama-3-1-70b', 'Llama 3.1 70b'],
    ['anthropic/claude-opus-5', 'Anthropic / Claude Opus 5'],
    ['openai/gpt-5.6-terra', 'Openai / Gpt 5.6 Terra'],
    ['cursor/composer-2.5', 'Cursor / Composer 2.5'],
    ['github-copilot/claude-opus-5-5', 'Github Copilot / Claude Opus 5.5'],
    ['anthropic/claude-haiku-4-5-20251001', 'Anthropic / Claude Haiku 4.5 20251001'],
    ['anthropic/claude-opus-4-5-20251101', 'Anthropic / Claude Opus 4.5 20251101'],
    ['anthropic/claude-haiku-5-5[effort=xhigh]', 'Anthropic / Claude Haiku 5.5 [effort=xhigh]'],
    ['gpt-5.6-terra[reasoning=high]', 'Gpt 5.6 Terra [reasoning=high]'],
    [
      'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      'Chatroom Local AI Gateway / Deepseek V4.1 Flash',
    ],
  ] as const)('formats model version tokens in %s', (modelId, expected) => {
    expect(getModelDisplayLabel(modelId)).toBe(expected);
  });

  it('keeps provider labels and pinned date tokens separate from model versions', () => {
    expect(getModelDisplayLabel('github-copilot/claude-haiku-4-5-20251001')).toBe(
      'Github Copilot / Claude Haiku 4.5 20251001'
    );
  });

  it('preserves short date components after long numeric tokens', () => {
    expect(getModelDisplayLabel('openai/gpt-4o-2024-11-20')).toBe('Openai / Gpt 4o 2024 11 20');
    expect(getModelDisplayLabel('openai/gpt-4-2025-04-14')).toBe('Openai / Gpt 4 2025 04 14');
    expect(getModelDisplayLabel('anthropic/claude-haiku-4-5-2025-10-01')).toBe(
      'Anthropic / Claude Haiku 4.5 2025 10 01'
    );
  });

  it('omits selected variant parameters while retaining dotted model versions', () => {
    expect(
      getModelDisplayLabel('anthropic/claude-opus-5-5[effort=high,thinking=enabled]', {
        omitParamKeys: new Set(['effort']),
      })
    ).toBe('Anthropic / Claude Opus 5.5 [thinking=enabled]');
  });
});

describe('getHarnessModelKeyLabel', () => {
  it('formats the harness and the title-cased model label', () => {
    expect(getHarnessModelKeyLabel('pi/claude-sonnet-4-20250514')).toBe(
      'Pi / Claude Sonnet 4 20250514'
    );
  });

  it('keeps provider-prefixed model ids intact after the harness', () => {
    expect(getHarnessModelKeyLabel('opencode-sdk/anthropic/claude-haiku-5-5[effort=xhigh]')).toBe(
      'OpenCode (SDK) / Anthropic / Claude Haiku 5.5 [effort=xhigh]'
    );
  });

  it('renders AI acronyms in gateway provider labels', () => {
    expect(
      getHarnessModelKeyLabel('opencode-sdk/chatroom-local-ai-gateway/deepseek-v4.1-flash')
    ).toBe('OpenCode (SDK) / Chatroom Local AI Gateway / Deepseek V4.1 Flash');
  });

  it('returns the harness display name when no model is present', () => {
    expect(getHarnessModelKeyLabel('claude-sdk')).toBe('Claude (SDK)');
  });
});

describe('getCompactModelId', () => {
  it('returns the last segment of a provider/model path', () => {
    expect(getCompactModelId('github-copilot/gpt-4o')).toBe('gpt-4o');
  });

  it('returns the model unchanged when there is no slash', () => {
    expect(getCompactModelId('auto')).toBe('auto');
  });

  it('returns the last segment for multi-segment paths', () => {
    expect(getCompactModelId('provider/subprovider/model-name')).toBe('model-name');
  });

  it('preserves raw model ids with hyphenated version tokens', () => {
    expect(getCompactModelId('anthropic/claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(getCompactModelId('anthropic/claude-haiku-4-5-2025-10-01')).toBe(
      'claude-haiku-4-5-2025-10-01'
    );
  });
});

describe('getCompactModelLabel', () => {
  it('returns title-cased model name for plain provider/model paths', () => {
    expect(getCompactModelLabel('github-copilot/gpt-4o')).toBe('Gpt 4o');
  });

  it('appends normalized reasoning level', () => {
    expect(getCompactModelLabel('gpt-5.6-terra[reasoning=high]')).toBe('Gpt 5.6 Terra [high]');
  });

  it('appends normalized effort level', () => {
    expect(getCompactModelLabel('claude-opus-4-8[effort=high]')).toBe('Claude Opus 4.8 [high]');
    expect(getCompactModelLabel('anthropic/claude-opus-5-5[effort=high]')).toBe(
      'Claude Opus 5.5 [high]'
    );
  });

  it('matches the full label model name for Claude haiku 5.5 variants', () => {
    expect(getCompactModelLabel('anthropic/claude-haiku-5-5[effort=xhigh]')).toBe(
      'Claude Haiku 5.5 [xhigh]'
    );
    expect(getCompactModelLabel('anthropic/claude-haiku-5-5[effort=high]')).toBe(
      'Claude Haiku 5.5 [high]'
    );
    expect(getCompactModelLabel('anthropic/claude-haiku-5-5')).toBe('Claude Haiku 5.5');
  });

  it('keeps date components separate in compact labels', () => {
    expect(getCompactModelLabel('openai/gpt-4o-2024-11-20')).toBe('Gpt 4o 2024 11 20');
    expect(getCompactModelLabel('openai/gpt-4-2025-04-14')).toBe('Gpt 4 2025 04 14');
    expect(getCompactModelLabel('anthropic/claude-haiku-4-5-2025-10-01')).toBe(
      'Claude Haiku 4.5 2025 10 01'
    );
  });

  it('preserves pinned date tokens in compact labels', () => {
    expect(getCompactModelLabel('anthropic/claude-opus-4-5-20251101')).toBe(
      'Claude Opus 4.5 20251101'
    );
  });

  it('appends a variant level', () => {
    expect(getCompactModelLabel('openai/gpt-6-luna[variant=high]')).toBe('Gpt 6 Luna [high]');
  });

  it('prefers effort over variant when both are present', () => {
    expect(getCompactModelLabel('openai/gpt-6-luna[effort=medium,variant=high]')).toBe(
      'Gpt 6 Luna [medium]'
    );
  });

  it('prefers effort over thinking when both are present', () => {
    expect(getCompactModelLabel('claude-opus-4-8[effort=high,thinking=enabled]')).toBe(
      'Claude Opus 4.8 [high]'
    );
  });

  it('renders boolean thinking marker as thinking', () => {
    expect(getCompactModelLabel('claude-opus-4-8[thinking=enabled]')).toBe(
      'Claude Opus 4.8 [thinking]'
    );
  });

  it('returns title-cased model name when no variant level exists', () => {
    expect(getCompactModelLabel('composer-2.5')).toBe('Composer 2.5');
    expect(getCompactModelLabel('auto')).toBe('Auto');
  });

  it('renders future non-boolean thinking values', () => {
    expect(getCompactModelLabel('gpt-5.6[thinking=high]')).toBe('Gpt 5.6 [high]');
  });

  it('falls back to a title-cased model name for malformed variants', () => {
    expect(getCompactModelLabel('gpt-5.6[reasoning]')).toBe('Gpt 5.6[reasoning]');
  });
});
