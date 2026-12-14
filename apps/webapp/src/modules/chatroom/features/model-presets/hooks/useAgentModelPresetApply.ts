'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useQueries } from 'convex/react';
import { useSessionId, useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useMemo, useRef, useState } from 'react';

import type { AgentModelPresetTarget } from './useAgentModelPresets';
import type {
  AgentModelPresetPreviewResult,
  ApplyAgentModelPresetResult,
  AssignmentToken,
} from '../types/modelPresets';

export interface UseAgentModelPresetApplyResult {
  plan: AgentModelPresetPreviewResult | undefined;
  /** A plan query rejection or the plan's own `unavailable` message. */
  unavailableMessage: string | null;
  isLoading: boolean;
  isApplying: boolean;
  apply: (args: {
    presetId: Id<'chatroom_agentModelPresets'>;
    expectedTeam: AssignmentToken;
    expectedPresetUpdatedAt: number;
  }) => Promise<ApplyAgentModelPresetResult>;
}

/**
 * The read-only reviewed plan and the confirming apply.
 *
 * The plan query keeps re-reading, so `Recheck` only returns the dialog to its
 * idle phase against the current plan. The in-flight ref stops a double click
 * from sending two applies.
 */
// fallow-ignore-next-line complexity
export function useAgentModelPresetApply(args: {
  target: AgentModelPresetTarget | null;
  presetId: Id<'chatroom_agentModelPresets'> | null;
}): UseAgentModelPresetApplyResult {
  const [sessionId] = useSessionId();
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    if (!args.target || !args.presetId || !sessionId) {
      return {} as Parameters<typeof useQueries>[0];
    }
    return {
      plan: {
        query: api.agentModelPresets.getAgentModelPresetApplyPlan,
        args: {
          sessionId,
          chatroomId: args.target.chatroomId,
          workspaceId: args.target.workspaceId,
          presetId: args.presetId,
        },
      },
    };
  }, [args.target, args.presetId, sessionId]);
  const result = useQueries(queries).plan as AgentModelPresetPreviewResult | Error | undefined;
  const plan = result instanceof Error ? undefined : result;
  const unavailableMessage =
    result instanceof Error ? result.message : (plan?.unavailable?.message ?? null);

  const applyMutation = useSessionMutation(api.agentModelPresets.applyAgentModelPreset);
  const inFlightRef = useRef(false);
  const [isApplying, setIsApplying] = useState(false);

  const apply = useCallback<UseAgentModelPresetApplyResult['apply']>(
    async (input) => {
      if (!args.target) throw new Error('No active workspace.');
      if (inFlightRef.current) throw new Error('An apply is already in progress.');
      inFlightRef.current = true;
      setIsApplying(true);
      try {
        return await applyMutation({
          chatroomId: args.target.chatroomId,
          workspaceId: args.target.workspaceId,
          presetId: input.presetId,
          expectedTeam: input.expectedTeam,
          expectedPresetUpdatedAt: input.expectedPresetUpdatedAt,
        });
      } finally {
        inFlightRef.current = false;
        setIsApplying(false);
      }
    },
    [applyMutation, args.target]
  );

  return {
    plan,
    unavailableMessage,
    isLoading: args.target !== null && args.presetId !== null && result === undefined,
    isApplying,
    apply,
  };
}
