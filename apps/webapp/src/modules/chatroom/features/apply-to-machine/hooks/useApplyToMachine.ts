'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useQueries } from 'convex/react';
import { useSessionId, useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useMemo, useRef } from 'react';

import type {
  ApplyToMachineCancelResult,
  ApplyToMachineDismissResult,
  ApplyToMachineRun,
  ApplyToMachineStartResult,
  ApplyToMachineTarget,
} from '../types/applyToMachine';

export interface UseApplyToMachineResult {
  /** undefined while the current-run read is loading; null when there is no run to show. */
  run: ApplyToMachineRun | null | undefined;
  isLoading: boolean;
  start: () => Promise<ApplyToMachineStartResult>;
  cancelRun: () => Promise<ApplyToMachineCancelResult>;
  dismissRun: () => Promise<ApplyToMachineDismissResult>;
}

/**
 * The one current-run read and the start, cancel, and dismiss mutations.
 *
 * `getCurrentRun` is scoped to the sidebar's own chatroom and reads at most one
 * run row. A query Error value maps to `null`, so the sidebar never paints an
 * error line for a loading, absent, foreign, or failed read. The in-flight ref
 * stops a double click from sending two starts.
 */
export function useApplyToMachine(target: ApplyToMachineTarget | null): UseApplyToMachineResult {
  const [sessionId] = useSessionId();
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    if (!target || !sessionId) return {} as Parameters<typeof useQueries>[0];
    return {
      run: {
        query: api.applyToMachine.getCurrentRun,
        args: { sessionId, chatroomId: target.chatroomId },
      },
    };
  }, [target, sessionId]);
  const result = useQueries(queries).run as ApplyToMachineRun | Error | undefined;
  const run = result instanceof Error ? null : result;

  const startMutation = useSessionMutation(api.applyToMachine.start);
  const cancelMutation = useSessionMutation(api.applyToMachine.cancel);
  const dismissMutation = useSessionMutation(api.applyToMachine.dismiss);
  const startInFlightRef = useRef(false);

  const start = useCallback(async (): Promise<ApplyToMachineStartResult> => {
    if (!target) throw new Error('No workspace to apply from.');
    if (startInFlightRef.current) throw new Error('An apply is already in progress.');
    startInFlightRef.current = true;
    try {
      return await startMutation({
        chatroomId: target.chatroomId,
        workspaceId: target.workspaceId,
      });
    } finally {
      startInFlightRef.current = false;
    }
  }, [startMutation, target]);

  const cancelRun = useCallback(async (): Promise<ApplyToMachineCancelResult> => {
    if (!run) throw new Error('No run to cancel.');
    return cancelMutation({ runId: run.runId });
  }, [cancelMutation, run]);

  const dismissRun = useCallback(async (): Promise<ApplyToMachineDismissResult> => {
    if (!run) throw new Error('No run to dismiss.');
    return dismissMutation({ runId: run.runId });
  }, [dismissMutation, run]);

  return {
    run,
    isLoading: target !== null && result === undefined,
    start,
    cancelRun,
    dismissRun,
  };
}
