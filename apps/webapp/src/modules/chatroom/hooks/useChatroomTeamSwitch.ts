'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  TeamSwitchConfirmDialogProps,
  TeamSwitchPhase,
} from '../components/team/TeamSwitchConfirmDialog';

import { describeError } from '@/lib/errors';

export type { TeamSwitchPhase };

type AssignmentToken = NonNullable<
  FunctionReturnType<typeof api.agents.getAgentFavoritePlan>['activeTeam']
>;
type SwitchResult = FunctionReturnType<typeof api.chatrooms.updateTeam>;

export interface TeamSwitchRequest {
  /** Target preset or structure id. The mutation takes the encoded string form. */
  teamStructureId: string;
  /** Display name the completion notice uses. */
  teamName: string;
}

export interface TeamSwitchFeedback {
  tone: 'info' | 'error';
  message: string;
}

export interface UseChatroomTeamSwitchResult {
  phase: TeamSwitchPhase;
  /** True while the trigger must be busy/disabled: checking or switching. */
  isBusy: boolean;
  requestSwitch: (request: TeamSwitchRequest) => void;
  dialogProps: TeamSwitchConfirmDialogProps;
  feedback: TeamSwitchFeedback | null;
  dismissFeedback: () => void;
}

interface PendingSwitch {
  request: TeamSwitchRequest;
  expectedTeam: AssignmentToken | null;
  agentCount: number;
}

const DEFAULT_ERROR = "Couldn't switch teams.";

function errorMessage(error: unknown): string {
  return describeError(error, { fallback: DEFAULT_ERROR }).message;
}

/**
 * Feedback for a completed switch that left unavailable machines behind.
 *
 * Unavailable (unregistered/foreign) machines never received a stop: no stop
 * was queued for them and their stale projections were cleared. They must not
 * be described as STOPPING or as reconnecting, because neither is true. When
 * every machine accepted, the switch is silent and this returns null.
 */
function switchNotice(
  teamName: string,
  unavailableMachineCount: number,
  acceptedStopCount: number
): TeamSwitchFeedback | null {
  if (unavailableMachineCount === 0) return null;

  const unavailable =
    unavailableMachineCount === 1
      ? '1 machine is unavailable, so no stop was queued for its agents and its status was cleared.'
      : `${unavailableMachineCount} machines are unavailable, so no stop was queued for their agents and their statuses were cleared.`;
  const stopping = acceptedStopCount > 0 ? ' Agents are stopping;' : '';
  return { tone: 'info', message: `Team switched to ${teamName}.${stopping} ${unavailable}` };
}

/**
 * One guarded owner of the team-switch sequence for every enabled team control.
 *
 * The first call is always `if-idle`: an idle room switches with no dialog, a busy room
 * returns the assignment token and agent count. Confirming re-sends the same target with
 * that token. Results after a chatroom change or unmount are ignored.
 */
// fallow-ignore-next-line complexity
export function useChatroomTeamSwitch({
  chatroomId,
}: {
  chatroomId: string;
}): UseChatroomTeamSwitchResult {
  const updateTeam = useSessionMutation(api.chatrooms.updateTeam);
  const [phase, setPhase] = useState<TeamSwitchPhase>('idle');
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [feedback, setFeedback] = useState<TeamSwitchFeedback | null>(null);
  const [confirmedError, setConfirmedError] = useState<string | null>(null);

  // Synchronous mirrors: state updates are async, and two clicks can land in the same tick.
  const phaseRef = useRef<TeamSwitchPhase>('idle');
  const busyRef = useRef(false);
  const generationRef = useRef(0);
  const previousChatroomIdRef = useRef(chatroomId);

  const moveTo = useCallback((next: TeamSwitchPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  // Ignore results from a previous chatroom. Changing rooms also resets every outcome.
  useEffect(() => {
    if (previousChatroomIdRef.current === chatroomId) return;
    previousChatroomIdRef.current = chatroomId;
    generationRef.current += 1;
    busyRef.current = false;
    setPending(null);
    moveTo('idle');
    setFeedback(null);
    setConfirmedError(null);
  }, [chatroomId, moveTo]);

  // A result that settles after unmount must not touch state or a later attempt.
  useEffect(() => () => void (generationRef.current += 1), []);

  const requestSwitch = useCallback(
    // fallow-ignore-next-line complexity
    async (request: TeamSwitchRequest) => {
      if (phaseRef.current !== 'idle' || busyRef.current) return;
      const generation = generationRef.current;
      busyRef.current = true;
      setFeedback(null);
      setPending(null);
      setConfirmedError(null);
      moveTo('checking');
      try {
        const choice: SwitchResult = await updateTeam({
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          teamStructureId: request.teamStructureId,
          confirmation: 'if-idle',
        });
        if (generation !== generationRef.current) return;
        if (choice.outcome === 'confirmation_required') {
          setPending({
            request,
            expectedTeam: choice.activeTeam,
            agentCount: choice.activeAgentCount,
          });
          moveTo('confirming');
          return;
        }
        if (choice.outcome === 'switched') {
          setFeedback(
            switchNotice(request.teamName, choice.unavailableMachineCount, choice.commandIds.length)
          );
          moveTo('idle');
          return;
        }
        if (choice.outcome === 'conflict') {
          // `if-idle` carries no expectation, so a conflict is not expected. Surface it
          // through the inline slot rather than pretending the switch happened.
          setFeedback({ tone: 'error', message: DEFAULT_ERROR });
          moveTo('idle');
          return;
        }
        // `unchanged`: the target is already active. Nothing to show.
        moveTo('idle');
      } catch (error) {
        if (generation !== generationRef.current) return;
        setFeedback({ tone: 'error', message: errorMessage(error) });
        moveTo('idle');
      } finally {
        busyRef.current = false;
      }
    },
    [chatroomId, moveTo, updateTeam]
  );

  const runConfirmed = useCallback(
    // fallow-ignore-next-line complexity
    async (target: PendingSwitch) => {
      if (busyRef.current) return;
      const generation = generationRef.current;
      busyRef.current = true;
      setConfirmedError(null);
      moveTo('switching');
      try {
        const result: SwitchResult = await updateTeam({
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          teamStructureId: target.request.teamStructureId,
          confirmation: 'confirmed',
          expectedTeam: target.expectedTeam,
        });
        if (generation !== generationRef.current) return;
        switch (result.outcome) {
          case 'switched':
            setFeedback(
              switchNotice(
                target.request.teamName,
                result.unavailableMachineCount,
                result.commandIds.length
              )
            );
            setPending(null);
            moveTo('idle');
            return;
          case 'unchanged':
            setPending(null);
            moveTo('idle');
            return;
          case 'conflict':
          case 'confirmation_required':
            // The backend does not answer a confirmed call with `confirmation_required`;
            // treat either as a conflict rather than retrying without the operator's consent.
            moveTo('conflict');
            return;
          default: {
            // A new outcome must be handled here: falling through would leave the dialog
            // in `switching` with every control disabled.
            const unhandled: never = result;
            throw new Error(`Unhandled updateTeam outcome: ${JSON.stringify(unhandled)}`);
          }
        }
      } catch (error) {
        if (generation !== generationRef.current) return;
        setConfirmedError(errorMessage(error));
        moveTo('error');
      } finally {
        busyRef.current = false;
      }
    },
    [chatroomId, moveTo, updateTeam]
  );

  const confirm = useCallback(() => {
    if (phaseRef.current !== 'confirming' || !pending) return;
    void runConfirmed(pending);
  }, [pending, runConfirmed]);

  const tryAgain = useCallback(() => {
    if (phaseRef.current !== 'conflict' || !pending) return;
    const request = pending.request;
    setPending(null);
    moveTo('idle');
    void requestSwitch(request);
  }, [moveTo, pending, requestSwitch]);

  const retry = useCallback(() => {
    if (phaseRef.current !== 'error' || !pending) return;
    void runConfirmed(pending);
  }, [pending, runConfirmed]);

  const cancel = useCallback(() => {
    if (phaseRef.current === 'switching') return;
    setPending(null);
    setConfirmedError(null);
    moveTo('idle');
  }, [moveTo]);

  const dismissFeedback = useCallback(() => setFeedback(null), []);

  const dialogProps = useMemo<TeamSwitchConfirmDialogProps>(
    // fallow-ignore-next-line complexity
    () => ({
      open:
        phase === 'confirming' ||
        phase === 'switching' ||
        phase === 'conflict' ||
        phase === 'error',
      phase,
      teamName: pending?.request.teamName ?? '',
      agentCount: pending?.agentCount ?? 0,
      errorMessage: confirmedError ?? undefined,
      onConfirm: confirm,
      onTryAgain: tryAgain,
      onRetry: retry,
      onCancel: cancel,
    }),
    [cancel, confirm, confirmedError, pending, phase, retry, tryAgain]
  );

  return {
    phase,
    isBusy: phase === 'checking' || phase === 'switching',
    requestSwitch: (request) => void requestSwitch(request),
    dialogProps,
    feedback,
    dismissFeedback,
  };
}
