'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { AGENT_MODEL_PRESET_LIMITS } from '@workspace/backend/src/domain/entities/agent-model-preset';
import { useQueries } from 'convex/react';
import { useSessionId, useSessionMutation } from 'convex-helpers/react/sessions';
import { useMemo } from 'react';

import type {
  ActiveAgentModelPreset,
  AgentModelPresetLimitValues,
  AgentModelPresetListResult,
  AgentModelPresetSummary,
  AssignmentToken,
  DeleteAgentModelPresetResult,
  PresetEditTarget,
  PresetEditorEntry,
  WriteAgentModelPresetResult,
} from '../types/modelPresets';

export interface AgentModelPresetTarget {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
}

export interface UseAgentModelPresetsResult {
  presets: readonly AgentModelPresetSummary[];
  activePreset: ActiveAgentModelPreset | null;
  activeTeam: AssignmentToken | null;
  limits: AgentModelPresetLimitValues;
  hasSavedConfiguration: boolean;
  unavailableReason: string | null;
  isLoading: boolean;
  write: (
    name: string,
    entries?: readonly PresetEditorEntry[] | undefined,
    edit?: PresetEditTarget | undefined
  ) => Promise<WriteAgentModelPresetResult>;
  remove: (presetId: Id<'chatroom_agentModelPresets'>) => Promise<DeleteAgentModelPresetResult>;
}

const NO_WORKSPACE_REASON = 'No active workspace. Open a workspace to use model presets.';
const NO_TEAM_REASON = 'Select a team to use model presets.';

/**
 * The list read and the save/delete writes for the active scope.
 *
 * `useQueries` turns an expected backend rejection into an Error value instead
 * of a render throw, exactly like the favourites hook. The query is the single
 * source: nothing is mirrored into local state.
 */
// fallow-ignore-next-line complexity
export function useAgentModelPresets(
  target: AgentModelPresetTarget | null
): UseAgentModelPresetsResult {
  const [sessionId] = useSessionId();
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    if (!target || !sessionId) return {} as Parameters<typeof useQueries>[0];
    return {
      list: {
        query: api.agentModelPresets.listAgentModelPresets,
        args: {
          sessionId,
          chatroomId: target.chatroomId,
          workspaceId: target.workspaceId,
        },
      },
    };
  }, [target, sessionId]);
  const result = useQueries(queries).list as AgentModelPresetListResult | Error | undefined;
  const list = result instanceof Error ? undefined : result;

  const writeMutation = useSessionMutation(api.agentModelPresets.writeAgentModelPreset);
  const removeMutation = useSessionMutation(api.agentModelPresets.deleteAgentModelPreset);

  const isLoading = target !== null && result === undefined;
  // fallow-ignore-next-line complexity
  const unavailableReason = (() => {
    if (target === null) return NO_WORKSPACE_REASON;
    if (result instanceof Error) return result.message;
    if (list?.unavailable) return list.unavailable.message;
    if (list && list.activeTeam === null) return NO_TEAM_REASON;
    return null;
  })();

  return {
    presets: list?.presets ?? [],
    activePreset: list?.activePreset ?? null,
    activeTeam: list?.activeTeam ?? null,
    limits: list?.limits ?? AGENT_MODEL_PRESET_LIMITS,
    hasSavedConfiguration: list?.hasSavedConfiguration ?? false,
    unavailableReason,
    isLoading,
    write: async (name, entries, edit) => {
      if (!target) throw new Error(NO_WORKSPACE_REASON);
      return writeMutation({
        chatroomId: target.chatroomId,
        workspaceId: target.workspaceId,
        name,
        ...(entries === undefined ? {} : { entries: entries.map((entry) => ({ ...entry })) }),
        ...(edit === undefined ? {} : { edit }),
      });
    },
    remove: async (presetId) => {
      if (!target) throw new Error(NO_WORKSPACE_REASON);
      return removeMutation({ chatroomId: target.chatroomId, presetId });
    },
  };
}
