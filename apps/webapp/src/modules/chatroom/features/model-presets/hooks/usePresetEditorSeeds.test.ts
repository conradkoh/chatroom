import { renderHook } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentModelPresetTarget } from './useAgentModelPresets';
import { usePresetEditorSeeds } from './usePresetEditorSeeds';
import type { AgentModelPresetEditorSeedsResult } from '../types/modelPresets';

const mocks = vi.hoisted(() => ({
  seedsResult: undefined as unknown,
  machineIdArg: undefined as string | undefined,
  queryArgs: undefined as Record<string, unknown> | undefined,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agentModelPresets: { getAgentModelPresetEditorSeeds: 'agentModelPresets:getEditorSeeds' },
  },
}));

vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, { args?: Record<string, unknown> } | undefined>) => {
    mocks.queryArgs = queries.seeds?.args;
    return { seeds: mocks.seedsResult };
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
}));

vi.mock('@/hooks/useMachineModels', () => ({
  useMachineModels: (machineId: string | undefined) => {
    mocks.machineIdArg = machineId;
    return { availableModels: { 'pi-sdk': ['provider/model-a'] }, isLoading: false };
  },
}));

vi.mock('@/hooks/useMachineCapabilities', () => ({
  useMachineCapabilities: () => ({
    availableHarnesses: ['pi-sdk'],
    harnessVersions: {},
    reported: true,
    isLoading: false,
  }),
}));

const target = {
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  workspaceId: 'workspace-1' as Id<'chatroom_workspaces'>,
} satisfies AgentModelPresetTarget;

const presetId = (value: string) => value as Id<'chatroom_agentModelPresets'>;

function seedsResult(overrides: {
  model?: string;
  updatedAt?: number;
  harness?: string;
}): AgentModelPresetEditorSeedsResult {
  return {
    machineId: 'machine-1',
    preset: {
      presetId: presetId('preset-deep'),
      name: 'Deep',
      updatedAt: overrides.updatedAt ?? 100,
    },
    seeds: [
      {
        role: 'coordinator',
        agentType: 'remote',
        agentHarness: (overrides.harness ??
          'pi-sdk') as AgentModelPresetEditorSeedsResult['seeds'][number]['agentHarness'],
        model: overrides.model ?? 'provider/model-a',
        optional: false,
      },
    ],
  };
}

type EditorArgs = Parameters<typeof usePresetEditorSeeds>[0];

const closed: EditorArgs = { target: null, mode: null, presetId: null, seedFromCurrent: false };
const editing = (id: string, seedFromCurrent = false): EditorArgs => ({
  target,
  mode: 'edit',
  presetId: presetId(id),
  seedFromCurrent,
});

describe('usePresetEditorSeeds', () => {
  beforeEach(() => {
    mocks.seedsResult = undefined;
    mocks.machineIdArg = undefined;
    mocks.queryArgs = undefined;
  });

  it('stays unseeded while the editor is closed, even if a result exists', () => {
    mocks.seedsResult = seedsResult({});

    const { result } = renderHook(() => usePresetEditorSeeds(closed));

    expect(result.current.seeds).toBeUndefined();
    expect(result.current.preset).toBeNull();
    expect(result.current.machineId).toBeNull();
  });

  it('pins the first resolved result for the open editor', () => {
    const first = seedsResult({ model: 'provider/model-a', updatedAt: 100 });
    mocks.seedsResult = first;

    const { result } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    expect(result.current.seeds).toBe(first.seeds);
    expect(result.current.machineId).toBe('machine-1');
    expect(result.current.preset).toEqual({
      presetId: 'preset-deep',
      name: 'Deep',
      updatedAt: 100,
    });
    expect(mocks.machineIdArg).toBe('machine-1');
    expect(result.current.modelsByHarness).toEqual({ 'pi-sdk': ['provider/model-a'] });
  });

  it('ignores later reactive updates while the same editor stays open', () => {
    const first = seedsResult({ model: 'provider/model-a', updatedAt: 100 });
    mocks.seedsResult = first;
    const { result, rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    mocks.seedsResult = seedsResult({ model: 'provider/model-b', updatedAt: 200 });
    rerender(editing('preset-deep'));

    expect(result.current.seeds).toBe(first.seeds);
    expect(result.current.seeds?.[0]?.model).toBe('provider/model-a');
    expect(result.current.preset?.updatedAt).toBe(100);
  });

  it('clears the pin on close and pins the fresh result on reopen', () => {
    mocks.seedsResult = seedsResult({ model: 'provider/model-a', updatedAt: 100 });
    const { result, rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });
    expect(result.current.seeds?.[0]?.model).toBe('provider/model-a');

    rerender(closed);
    expect(result.current.seeds).toBeUndefined();
    expect(result.current.preset).toBeNull();

    const reopened = seedsResult({ model: 'provider/model-b', updatedAt: 200 });
    mocks.seedsResult = reopened;
    rerender(editing('preset-deep'));

    expect(result.current.seeds).toBe(reopened.seeds);
    expect(result.current.preset?.updatedAt).toBe(200);
  });

  it('repins when the edited preset changes without closing', () => {
    mocks.seedsResult = seedsResult({ model: 'provider/model-a' });
    const { result, rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    const other = seedsResult({ model: 'provider/model-b', harness: 'cursor-sdk' });
    mocks.seedsResult = other;
    rerender(editing('preset-fast'));

    expect(result.current.seeds).toBe(other.seeds);
    expect(result.current.seeds?.[0]?.agentHarness).toBe('cursor-sdk');
  });

  it('merges a seeded harness that machine capabilities do not report', () => {
    mocks.seedsResult = seedsResult({ harness: 'cursor-sdk' });

    const { result } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    expect(result.current.harnesses.map((harness) => harness.name)).toEqual([
      'pi-sdk',
      'cursor-sdk',
    ]);
  });

  it('sends the seed source only for an update-from-current edit', () => {
    mocks.seedsResult = seedsResult({});
    const { rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep', true),
    });
    expect(mocks.queryArgs).toMatchObject({ presetId: 'preset-deep', seedFromCurrent: true });

    rerender(editing('preset-deep', false));
    expect(mocks.queryArgs).not.toHaveProperty('seedFromCurrent');
  });

  it('repins when only the seed source changes for the same preset', () => {
    mocks.seedsResult = seedsResult({ model: 'provider/stored' });
    const { result, rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep', false),
    });
    expect(result.current.seeds?.[0]?.model).toBe('provider/stored');

    const live = seedsResult({ model: 'provider/live' });
    mocks.seedsResult = live;
    rerender(editing('preset-deep', true));

    expect(result.current.seeds).toBe(live.seeds);
    expect(result.current.seeds?.[0]?.model).toBe('provider/live');
  });

  it('surfaces a query error only while nothing is pinned', () => {
    mocks.seedsResult = new Error('Seed read failed.');

    const { result, rerender } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    expect(result.current.loadError).toBe('Seed read failed.');
    expect(result.current.seeds).toBeUndefined();

    const pinned = seedsResult({ model: 'provider/model-a' });
    mocks.seedsResult = pinned;
    rerender(editing('preset-deep'));
    expect(result.current.loadError).toBeNull();
    expect(result.current.seeds).toBe(pinned.seeds);

    mocks.seedsResult = new Error('Later failure.');
    rerender(editing('preset-deep'));
    expect(result.current.loadError).toBeNull();
    expect(result.current.seeds).toBe(pinned.seeds);
  });

  it('surfaces the unavailable message from a pinned result', () => {
    mocks.seedsResult = {
      machineId: null,
      preset: null,
      seeds: [],
      unavailable: { code: 'preset_not_found', message: 'This preset is no longer available.' },
    } satisfies AgentModelPresetEditorSeedsResult;

    const { result } = renderHook((props) => usePresetEditorSeeds(props), {
      initialProps: editing('preset-deep'),
    });

    expect(result.current.loadError).toBe('This preset is no longer available.');
    expect(result.current.seeds).toBeUndefined();
    expect(result.current.preset).toBeNull();
  });
});
