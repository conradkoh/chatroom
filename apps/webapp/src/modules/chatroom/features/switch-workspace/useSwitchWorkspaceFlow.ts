'use client';

import { useCallback, useRef, useState } from 'react';

import { classifySwitchError, type SwitchError } from './lib/switchWorkspaceCopy';

import {
  useChatroomWorkspace,
  type SwitchWorkspaceResult,
} from '@/modules/chatroom/context/ChatroomWorkspaceContext';
import { getWorkspaceDisplayHostname } from '@/modules/chatroom/types/workspace';

export type SwitchStage = 'choose' | 'review' | 'submitting' | 'done';

/** `switch` moves an existing workspace. `connect` links a chatroom that has none. */
export type SwitchFlowMode = 'switch' | 'connect';

export interface SwitchTarget {
  machineId: string;
  machineLabel: string;
  /** False for an offline machine: the switch still works, agents cannot start there yet. */
  connected: boolean;
  workingDir: string;
}

/** The workspace the chatroom had when Review started. Frozen. */
export interface SwitchFrom {
  registryId: string;
  machineId: string | null;
  machineLabel: string;
  workingDir: string;
}

/**
 * The previous-workspace expectation frozen when Review starts. One discriminated
 * value, so "connect with a previous workspace" and "switch with none frozen"
 * cannot be represented. `connect` carries no `from` because there is none.
 */
export type FrozenFrom = { kind: 'switch'; from: SwitchFrom } | { kind: 'connect' };

export interface SwitchWorkspaceFlow {
  stage: SwitchStage;
  /** stage === 'submitting' */
  busy: boolean;
  target: SwitchTarget | null;
  /** The frozen previous-workspace expectation. Null until Review starts. */
  frozenFrom: FrozenFrom | null;
  /** Derived from `frozenFrom` once frozen; before that it follows the live workspace. */
  mode: SwitchFlowMode;
  acknowledged: boolean;
  error: SwitchError | null;
  result: SwitchWorkspaceResult | null;
  /** stage === 'review' and the live active workspace id differs from the frozen expectation. */
  stale: boolean;
  /** Choose → Review. Freezes the live workspace, or freezes the no-workspace expectation in connect mode. Clears error and acknowledgement. */
  startReview(target: SwitchTarget): void;
  /** Review → Choose. Ignored unless stage is 'review'. Keeps target so the chooser prefills. */
  back(): void;
  setAcknowledged(value: boolean): void;
  /** Clears the error only. */
  clearError(): void;
  /** Review → submitting → done. Never throws. No-op unless stage is 'review', acknowledged, and the live id equals the frozen expectation. */
  submit(): Promise<void>;
  /** Conflict → Choose. Clears error, target and the frozen expectation, so the chooser shows the live workspace. */
  reviewCurrent(): void;
  /** Any → Choose with nothing selected. Used by the checklist after Continue. */
  reset(): void;
}

/**
 * The switch stage machine shared by the dialog and the setup checklist.
 *
 * It owns only local state and reads the live workspace from the context. `submit` is the sole
 * caller of the context's `switchWorkspace`, and it refuses to run when the live workspace changed
 * after Review froze its expectation — otherwise the user would confirm one workspace's consequences
 * and move away from another. The expectation is the live workspace id in switch mode and no
 * workspace in connect mode, where a workspace appearing mid-review is the same conflict. The
 * context sends that expectation to the backend as `expectedWorkspaceId`.
 */
// fallow-ignore-next-line complexity
export function useSwitchWorkspaceFlow(): SwitchWorkspaceFlow {
  const { activeWorkspace, switchWorkspace } = useChatroomWorkspace();
  const liveId = activeWorkspace?._registryId ?? null;
  // Latest live id for submit(), which runs after awaits. Written during render (same pattern as FixedModal's onCloseRef).
  const liveIdRef = useRef(liveId);
  liveIdRef.current = liveId;

  const [stage, setStage] = useState<SwitchStage>('choose');
  const [target, setTarget] = useState<SwitchTarget | null>(null);
  // Frozen at Review. Null before Review starts.
  const [frozenFrom, setFrozenFrom] = useState<FrozenFrom | null>(null);
  const [acknowledged, setAcknowledgedState] = useState(false);
  const [error, setError] = useState<SwitchError | null>(null);
  const [result, setResult] = useState<SwitchWorkspaceResult | null>(null);

  const expectedLiveId =
    frozenFrom === null ? null : frozenFrom.kind === 'switch' ? frozenFrom.from.registryId : null;
  const stale = stage === 'review' && frozenFrom !== null && liveId !== expectedLiveId;
  // Before Review the mode follows the live workspace; after Review it stays frozen.
  const mode: SwitchFlowMode =
    frozenFrom !== null ? frozenFrom.kind : activeWorkspace === null ? 'connect' : 'switch';

  const startReview = useCallback(
    (next: SwitchTarget) => {
      if (activeWorkspace?._registryId) {
        setFrozenFrom({
          kind: 'switch',
          from: {
            registryId: activeWorkspace._registryId,
            machineId: activeWorkspace.machineId,
            machineLabel: getWorkspaceDisplayHostname(activeWorkspace),
            workingDir: activeWorkspace.workingDir,
          },
        });
      } else if (!activeWorkspace) {
        setFrozenFrom({ kind: 'connect' });
      } else {
        return;
      }
      setTarget(next);
      setAcknowledgedState(false);
      setError(null);
      setStage('review');
    },
    [activeWorkspace]
  );

  const back = useCallback(() => {
    setStage((current) => (current === 'review' ? 'choose' : current));
  }, []);

  const setAcknowledged = useCallback(
    (value: boolean) => {
      if (stage === 'submitting') return;
      setAcknowledgedState(value);
    },
    [stage]
  );

  const clearError = useCallback(() => setError(null), []);

  // fallow-ignore-next-line complexity
  const submit = useCallback(async () => {
    if (stage !== 'review' || !acknowledged || !target || !frozenFrom) return;
    // Stale: the live id differs from the frozen expectation; the conflict panel is showing.
    if (liveIdRef.current !== expectedLiveId) return;
    setError(null);
    setStage('submitting');
    try {
      const next = await switchWorkspace(target.machineId, target.workingDir);
      setResult(next);
      setStage('done');
    } catch (err) {
      const classified = classifySwitchError(err);
      setError(classified);
      setStage(classified.kind === 'invalid-path' ? 'choose' : 'review');
    }
  }, [acknowledged, expectedLiveId, frozenFrom, stage, switchWorkspace, target]);

  const reviewCurrent = useCallback(() => {
    setError(null);
    setTarget(null);
    setFrozenFrom(null);
    setAcknowledgedState(false);
    setStage('choose');
  }, []);

  const reset = useCallback(() => {
    setStage('choose');
    setTarget(null);
    setFrozenFrom(null);
    setAcknowledgedState(false);
    setError(null);
    setResult(null);
  }, []);

  return {
    stage,
    busy: stage === 'submitting',
    target,
    frozenFrom,
    mode,
    acknowledged,
    error,
    result,
    stale,
    startReview,
    back,
    setAcknowledged,
    clearError,
    submit,
    reviewCurrent,
    reset,
  };
}
