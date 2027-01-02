'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useQueries } from 'convex/react';
import { useSessionId } from 'convex-helpers/react/sessions';
import { useMemo, useState } from 'react';

import type { AgentModelPresetTarget } from './useAgentModelPresets';
import type { HarnessOption } from '../../../direct-harness/hooks/useHarnessConfig';
import { getHarnessDisplayName } from '../../../types/machine';
import type { AgentModelPresetEditorSeedsResult, PresetEditorSeedRow } from '../types/modelPresets';

import { useMachineCapabilities } from '@/hooks/useMachineCapabilities';
import { useMachineModels } from '@/hooks/useMachineModels';

export interface UsePresetEditorSeedsResult {
  seeds: readonly PresetEditorSeedRow[] | undefined;
  preset: AgentModelPresetEditorSeedsResult['preset'];
  loadError: string | null;
  machineId: string | null;
  harnesses: readonly HarnessOption[];
  modelsByHarness: Readonly<Record<string, readonly string[]>>;
  modelsLoading: boolean;
}

/**
 * The editor seed read for the open dialog. The query runs only while the
 * editor is open. The first resolved result stays pinned for that open, so a
 * later reactive update never changes the rows or the edit revision under the
 * user. Closing the editor or changing the edited preset clears the pin.
 */
// fallow-ignore-next-line complexity
export function usePresetEditorSeeds(args: {
  target: AgentModelPresetTarget | null;
  mode: 'create' | 'edit' | null;
  presetId: Id<'chatroom_agentModelPresets'> | null;
  seedFromCurrent: boolean;
}): UsePresetEditorSeedsResult {
  const [sessionId] = useSessionId();
  const { target, mode, presetId, seedFromCurrent } = args;
  // fallow-ignore-next-line complexity
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    if (!target || !mode || !sessionId) return {} as Parameters<typeof useQueries>[0];
    return {
      seeds: {
        query: api.agentModelPresets.getAgentModelPresetEditorSeeds,
        args: {
          sessionId,
          chatroomId: target.chatroomId,
          workspaceId: target.workspaceId,
          ...(mode === 'edit' && presetId ? { presetId } : {}),
          ...(mode === 'edit' && presetId && seedFromCurrent ? { seedFromCurrent: true } : {}),
        },
      },
    };
  }, [target, mode, presetId, seedFromCurrent, sessionId]);
  const result = useQueries(queries).seeds as AgentModelPresetEditorSeedsResult | Error | undefined;

  const seedSourceKey = mode === 'edit' && seedFromCurrent ? 'current' : 'stored';
  const pinKey =
    mode && target
      ? `${mode}|${mode === 'edit' ? (presetId ?? '') : ''}|${seedSourceKey}|${target.chatroomId}|${target.workspaceId}`
      : null;
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [pinned, setPinned] = useState<AgentModelPresetEditorSeedsResult | null>(null);
  if (pinKey === null && pinnedKey !== null) {
    setPinnedKey(null);
    setPinned(null);
  } else if (
    pinKey !== null &&
    pinnedKey !== pinKey &&
    result !== undefined &&
    !(result instanceof Error)
  ) {
    setPinnedKey(pinKey);
    setPinned(result);
  }

  const machineId = pinned?.machineId ?? null;
  const { availableModels, isLoading: modelsLoading } = useMachineModels(machineId ?? undefined);
  const capabilities = useMachineCapabilities(machineId);

  // fallow-ignore-next-line complexity
  const harnesses = useMemo<readonly HarnessOption[]>(() => {
    const options: HarnessOption[] = capabilities.availableHarnesses.map((name) => {
      const version = capabilities.harnessVersions[name];
      return {
        name,
        displayName: getHarnessDisplayName(name),
        agents: [],
        providers: [],
        ...(version ? { version } : {}),
      };
    });
    const known = new Set(options.map((option) => option.name));
    for (const seed of pinned?.seeds ?? []) {
      if (seed.agentHarness && !known.has(seed.agentHarness)) {
        known.add(seed.agentHarness);
        options.push({
          name: seed.agentHarness,
          displayName: getHarnessDisplayName(seed.agentHarness),
          agents: [],
          providers: [],
        });
      }
    }
    return options;
  }, [capabilities.availableHarnesses, capabilities.harnessVersions, pinned]);

  const loadError =
    result instanceof Error && pinned === null
      ? result.message
      : (pinned?.unavailable?.message ?? null);

  return {
    // The pinned array is returned as-is: its identity must stay stable for
    // the open, and the dialog only reads it (row edits copy before writing).
    seeds: pinned && !pinned.unavailable ? pinned.seeds : undefined,
    preset: pinned?.preset ?? null,
    loadError,
    machineId,
    harnesses,
    modelsByHarness: availableModels,
    modelsLoading,
  };
}
