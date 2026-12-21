import { describe, expect, it } from 'vitest';

import {
  applyHarnessVersions,
  resolveNativeHarnessOptions,
  resolveSelectedHarnessName,
} from './harness-selection';
import type { HarnessOption } from '../hooks/useHarnessConfig';

function harness(name: string): HarnessOption {
  return { name, displayName: name, agents: [], providers: [] };
}

describe('applyHarnessVersions', () => {
  it('merges version into harness options', () => {
    const harnesses = [
      { name: 'opencode-sdk', displayName: 'OpenCode (SDK)', agents: [], providers: [] },
    ];
    const result = applyHarnessVersions(harnesses, {
      'opencode-sdk': { version: '1.17.18', major: 1 },
    });
    expect(result[0].version).toEqual({ version: '1.17.18', major: 1 });
    expect(result[0].displayName).toBe('OpenCode (SDK) v1.17.18');
  });

  it('returns harnesses unchanged when versions is undefined', () => {
    const harnesses = [
      { name: 'opencode-sdk', displayName: 'OpenCode (SDK)', agents: [], providers: [] },
    ];
    expect(applyHarnessVersions(harnesses, undefined)).toBe(harnesses);
  });

  it('returns harnesses unchanged when harness has no matching version', () => {
    const harnesses = [
      { name: 'opencode-sdk', displayName: 'OpenCode (SDK)', agents: [], providers: [] },
    ];
    const result = applyHarnessVersions(harnesses, {
      'cursor-sdk': { version: '1.0.0', major: 1 },
    });
    expect(result[0].version).toBeUndefined();
  });
});

describe('resolveNativeHarnessOptions', () => {
  const FULL_CATALOG = ['pi-sdk', 'cursor-sdk', 'opencode-sdk', 'claude-sdk', 'deepseek-sdk'];

  it('returns the full five-harness catalog while capabilities are loading', () => {
    expect(resolveNativeHarnessOptions(undefined).map((h) => h.name)).toEqual(FULL_CATALOG);
    expect(resolveNativeHarnessOptions(undefined)[0]?.displayName).toBe('Pi (SDK)');
    expect(resolveNativeHarnessOptions(undefined).at(-1)?.displayName).toBe('DeepSeek (SDK)');
  });

  it('returns only daemon-reported native harnesses in catalog order', () => {
    const reported = [
      harness('legacy-harness'),
      harness('opencode-sdk'),
      harness('cursor-sdk'),
      harness('pi-sdk'),
    ];
    expect(resolveNativeHarnessOptions(reported).map((h) => h.name)).toEqual([
      'pi-sdk',
      'cursor-sdk',
      'opencode-sdk',
    ]);
  });

  it('returns an empty list when the resolved capabilities report no harnesses', () => {
    expect(resolveNativeHarnessOptions([]).map((h) => h.name)).toEqual([]);
  });

  it('merges daemon-reported agents and providers into catalog entries and keeps the catalog display name', () => {
    const reported = [
      {
        ...harness('opencode-sdk'),
        displayName: 'Opencode',
        agents: [{ name: 'build', mode: 'primary' as const }],
        providers: [{ providerID: 'openai', name: 'OpenAI', models: [] }],
      },
    ];

    const resolved = resolveNativeHarnessOptions(reported);
    expect(resolved.map((h) => h.name)).toEqual(['opencode-sdk']);
    expect(resolved.find((h) => h.name === 'opencode-sdk')?.displayName).toBe('OpenCode (SDK)');
    expect(resolved.find((h) => h.name === 'opencode-sdk')?.agents).toHaveLength(1);
  });

  it('lists a reported deepseek-sdk option with its display name', () => {
    const resolved = resolveNativeHarnessOptions([harness('deepseek-sdk'), harness('cursor-sdk')]);
    expect(resolved.map((h) => [h.name, h.displayName])).toEqual([
      ['cursor-sdk', 'Cursor (SDK)'],
      ['deepseek-sdk', 'DeepSeek (SDK)'],
    ]);
  });

  it('ignores non-native harnesses from daemon reports', () => {
    const reported = [harness('legacy-harness'), harness('cursor-sdk')];
    expect(resolveNativeHarnessOptions(reported).map((h) => h.name)).toEqual(['cursor-sdk']);
  });
});

describe('resolveSelectedHarnessName default preference', () => {
  it('prefers pi-sdk when available', () => {
    const harnesses = [harness('opencode-sdk'), harness('cursor-sdk'), harness('pi-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'missing')).toBe('pi-sdk');
  });

  it('falls back to cursor-sdk when pi-sdk is unavailable', () => {
    const harnesses = [harness('opencode-sdk'), harness('cursor-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'missing')).toBe('cursor-sdk');
  });

  it('falls back to opencode-sdk when only opencode-sdk is available', () => {
    const harnesses = [harness('opencode-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'missing')).toBe('opencode-sdk');
  });

  it('returns pi-sdk when no harnesses are available', () => {
    expect(resolveSelectedHarnessName([], 'missing')).toBe('missing');
  });

  it('keeps deepseek-sdk last so it is not the default while another harness is available', () => {
    const harnesses = [harness('deepseek-sdk'), harness('cursor-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'missing')).toBe('cursor-sdk');
  });
});

describe('resolveSelectedHarnessName', () => {
  it('keeps the selected harness when it is available', () => {
    const harnesses = [harness('opencode-sdk'), harness('cursor-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'cursor-sdk')).toBe('cursor-sdk');
  });

  it('falls back to default when selected harness is unavailable', () => {
    const harnesses = [harness('opencode-sdk'), harness('cursor-sdk')];
    expect(resolveSelectedHarnessName(harnesses, 'missing-harness')).toBe('cursor-sdk');
  });
});
