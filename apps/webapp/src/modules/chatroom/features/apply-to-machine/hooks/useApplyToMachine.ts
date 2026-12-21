'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useQueries } from 'convex/react';
import { useSessionId, useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useMemo, useRef, useState } from 'react';

import { APPLY_TO_MACHINE_COPY, mapApplyToMachineUnavailable } from '../lib/applyToMachineCopy';
import type {
  ApplyToMachinePlan,
  ApplyToMachineResult,
  ApplyToMachineTarget,
} from '../types/applyToMachine';

export interface UseApplyToMachineResult {
  plan: ApplyToMachinePlan | undefined;
  isLoading: boolean;
  /** Inline unavailable reason from the plan, a query error, or the missing workspace. */
  unavailableReason: string | null;
  isApplying: boolean;
  apply: () => Promise<ApplyToMachineResult>;
  /** Return the dialog to the current plan read after a stale-source outcome. */
  reviewAgain: () => void;
}

/**
 * The read-only bulk plan and the one confirming apply.
 *
 * The plan query keeps re-reading, so a stale-source outcome only returns the
 * dialog to its idle phase against the current plan. The in-flight ref stops a
 * double click from sending two applies. The client sends back only the plan
 * token; the backend re-derives every target, count, and write.
 */
// fallow-ignore-next-line complexity
export function useApplyToMachine(target: ApplyToMachineTarget | null): UseApplyToMachineResult {
  const [sessionId] = useSessionId();
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    if (!target || !sessionId) return {} as Parameters<typeof useQueries>[0];
    return {
      plan: {
        query: api.applyToMachine.getApplyToMachinePlan,
        args: { sessionId, chatroomId: target.chatroomId, workspaceId: target.workspaceId },
      },
    };
  }, [target, sessionId]);
  const result = useQueries(queries).plan as ApplyToMachinePlan | Error | undefined;
  const queryError = result instanceof Error ? result : null;
  const plan = result instanceof Error ? undefined : result;

  const applyMutation = useSessionMutation(api.applyToMachine.applyToMachine);
  const inFlightRef = useRef(false);
  const [isApplying, setIsApplying] = useState(false);

  const unavailableReason =
    target === null
      ? APPLY_TO_MACHINE_COPY.unavailableNoWorkspace
      : mapApplyToMachineUnavailable(plan?.unavailable ?? null, queryError);

  // fallow-ignore-next-line complexity
  const apply = useCallback(async (): Promise<ApplyToMachineResult> => {
    if (!target || !plan || plan.unavailable) throw new Error('No plan to apply.');
    if (inFlightRef.current) throw new Error('An apply is already in progress.');
    inFlightRef.current = true;
    setIsApplying(true);
    try {
      return await applyMutation({
        chatroomId: target.chatroomId,
        workspaceId: target.workspaceId,
        token: plan.token,
      });
    } finally {
      inFlightRef.current = false;
      setIsApplying(false);
    }
  }, [applyMutation, plan, target]);

  return {
    plan,
    isLoading: target !== null && result === undefined,
    unavailableReason,
    isApplying,
    apply,
    reviewAgain: () => undefined,
  };
}
