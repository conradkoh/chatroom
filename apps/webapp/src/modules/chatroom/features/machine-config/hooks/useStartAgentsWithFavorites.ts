'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useConvex } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { useSessionId, useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

const START_FAVORITES_CHECK_TIMEOUT_MS = 4000;
const DEFAULT_APPLY_ERROR = 'Failed to apply favourites';

type FavoritePlan = FunctionReturnType<typeof api.agents.getAgentFavoritePlan>;
export type FavoriteOffer = FavoritePlan['offers'][number];
type AssignmentToken = NonNullable<FavoritePlan['activeTeam']>;

export type StartFavoritesCheckFailure = 'no_session' | 'timeout' | 'error';
export type StartFavoritesDialogContext = 'start' | 'message';

export type StartFlowPhase =
  | 'idle'
  | 'checking'
  | 'prompt'
  | 'applying'
  | 'apply-error'
  | 'starting'
  | 'stale-team'
  | 'rechecking';

export interface StartFavoriteFailure {
  role: string;
  workspaceId: string;
  workspaceLabel: string;
  message: string;
}

/** Props of `components/StartWithFavoritesDialog.tsx`. */
export interface StartWithFavoritesDialogProps {
  open: boolean;
  phase: StartFlowPhase;
  /** Configure/change offers from the backend plan, in team order. */
  offers: readonly FavoriteOffer[];
  /** Number of active workspaces the plan covered; labels render only above one. */
  planWorkspaceCount: number;
  failures: readonly StartFavoriteFailure[];
  onUseFavourites: () => void;
  onStartWithCurrent: () => void;
  onStartAnyway: () => void;
  onRecheck: () => void;
  onCancel: () => void;
  /** Element focus returns to when the dialog closes: the play button that started the flow. */
  finalFocusRef?: RefObject<HTMLElement | null>;
  /** Copy variant. Defaults to 'start'. */
  context?: StartFavoritesDialogContext;
}

export interface UseStartAgentsWithFavoritesOptions {
  chatroomId: string;
  /** `start` for start controls; `wake` before a message wakes the team. */
  planMode?: 'start' | 'wake';
  /** Called before every check (initial and recheck) so the caller clears its report slot. */
  onAttemptStart?: () => void;
  /**
   * The caller's start action. `expectedTeam` is absent when the check itself failed or
   * timed out, because the client cannot prove which team it is starting.
   */
  start: (info: {
    appliedCount: number;
    expectedTeam?: AssignmentToken;
    checkFailure?: StartFavoritesCheckFailure;
  }) => Promise<void>;
}

export interface UseStartAgentsWithFavoritesResult {
  phase: StartFlowPhase;
  isBusy: boolean;
  requestStart: () => void;
  dialogProps: StartWithFavoritesDialogProps;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : DEFAULT_APPLY_ERROR;
}

function activeTeamArgument(token: AssignmentToken | null): AssignmentToken | undefined {
  return token ?? undefined;
}

/**
 * One-shot favourites-backed start flow.
 *
 * The plan is read once per attempt through the Convex client (not a subscription). A
 * counter plus a 4000 ms timer means a late response after a timeout, cancel, room change
 * or unmount cannot re-enter the flow. `expectedTeam` travels from the plan through apply
 * and into the start request; the error/timeout fallback has no trustworthy token.
 */
// fallow-ignore-next-line complexity
export function useStartAgentsWithFavorites({
  chatroomId,
  planMode,
  onAttemptStart,
  start,
}: UseStartAgentsWithFavoritesOptions): UseStartAgentsWithFavoritesResult {
  const [sessionId] = useSessionId();
  const convex = useConvex();
  const applyFavourites = useSessionMutation(api.agents.applyTopAgentFavorites);

  const [phase, setPhase] = useState<StartFlowPhase>('idle');
  const [offers, setOffers] = useState<readonly FavoriteOffer[]>([]);
  const [planWorkspaceCount, setPlanWorkspaceCount] = useState(0);
  const [failures, setFailures] = useState<readonly StartFavoriteFailure[]>([]);
  const [startedFromDialog, setStartedFromDialog] = useState(false);

  // Synchronous mirrors so two clicks in one tick cannot start two attempts.
  const phaseRef = useRef<StartFlowPhase>('idle');
  const attemptRef = useRef(0);
  const appliedRef = useRef(0);
  const activeTeamRef = useRef<AssignmentToken | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousChatroomIdRef = useRef(chatroomId);

  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  }, [start]);
  const onAttemptStartRef = useRef(onAttemptStart);
  useEffect(() => {
    onAttemptStartRef.current = onAttemptStart;
  }, [onAttemptStart]);

  const moveTo = useCallback((next: StartFlowPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Any result that settles after a room change or unmount must be ignored.
  useEffect(() => {
    if (previousChatroomIdRef.current === chatroomId) return;
    previousChatroomIdRef.current = chatroomId;
    attemptRef.current += 1;
    clearTimer();
    moveTo('idle');
  }, [chatroomId, clearTimer, moveTo]);

  useEffect(
    () => () => {
      attemptRef.current += 1;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    []
  );

  const finish = useCallback(
    // fallow-ignore-next-line complexity
    async (
      count: number,
      expectedTeam: AssignmentToken | null,
      fromDialog: boolean,
      attempt?: number,
      checkFailure?: StartFavoritesCheckFailure
    ) => {
      // A start that settles after unmount, cancel or a room change must not run
      // against the old surface (or a replacement callback with a stale token).
      if (attempt !== undefined && attemptRef.current !== attempt) return;
      setStartedFromDialog(fromDialog);
      moveTo('starting');
      try {
        await startRef.current({
          appliedCount: count,
          ...(activeTeamArgument(expectedTeam) === undefined
            ? {}
            : { expectedTeam: expectedTeam as AssignmentToken }),
          ...(checkFailure ? { checkFailure } : {}),
        });
      } catch (error) {
        // The caller owns user-facing error feedback; the controller only logs.
        console.error('Start-all request failed; the start flow returned to idle.', error);
      } finally {
        setStartedFromDialog(false);
        moveTo('idle');
      }
    },
    [moveTo]
  );

  const runCheck = useCallback(
    // fallow-ignore-next-line complexity
    async (mode: 'checking' | 'rechecking') => {
      onAttemptStartRef.current?.();
      if (!sessionId) {
        console.warn(
          'Start-all favourite check has no session; starting with the current configuration.'
        );
        void finish(0, null, false, undefined, 'no_session');
        return;
      }
      const attempt = attemptRef.current + 1;
      attemptRef.current = attempt;
      setFailures([]);
      setOffers([]);
      setPlanWorkspaceCount(0);
      appliedRef.current = 0;
      activeTeamRef.current = null;
      moveTo(mode);
      clearTimer();
      timerRef.current = setTimeout(() => {
        if (attemptRef.current !== attempt) return;
        attemptRef.current += 1;
        console.warn(
          `Start-all favourite check timed out after ${START_FAVORITES_CHECK_TIMEOUT_MS}ms; starting with the current configuration.`
        );
        void finish(0, null, false, undefined, 'timeout');
      }, START_FAVORITES_CHECK_TIMEOUT_MS);

      try {
        const plan = await convex.query(api.agents.getAgentFavoritePlan, {
          sessionId,
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          mode: planMode ?? 'start',
        });
        if (attemptRef.current !== attempt) return;
        clearTimer();
        activeTeamRef.current = plan.activeTeam;
        const dialogOffers = plan.offers.filter((offer) => offer.kind !== 'candidate');
        if (dialogOffers.length === 0) {
          void finish(0, plan.activeTeam, false);
          return;
        }
        setOffers(dialogOffers);
        setPlanWorkspaceCount(plan.workspaceCount);
        moveTo('prompt');
      } catch (error) {
        if (attemptRef.current !== attempt) return;
        clearTimer();
        console.warn(
          'Start-all favourite check failed; starting with the current configuration.',
          error
        );
        void finish(0, null, false, undefined, 'error');
      }
    },
    [chatroomId, clearTimer, convex, finish, moveTo, planMode, sessionId]
  );

  const requestStart = useCallback(() => {
    if (phaseRef.current !== 'idle') return;
    void runCheck('checking');
  }, [runCheck]);

  // fallow-ignore-next-line complexity
  const confirmFavourites = useCallback(async () => {
    if (phaseRef.current !== 'prompt') return;
    const token = activeTeamRef.current;
    if (!token) {
      // The backend returns an empty plan without an assignment; this is defensive only.
      void finish(0, null, true);
      return;
    }
    // Capture the attempt before awaiting: unmount, cancel or a room change bumps
    // the generation, and a late result must be dropped before any state change.
    const attempt = attemptRef.current;
    moveTo('applying');
    try {
      const result = await applyFavourites({
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        mode: 'start',
        expectedTeam: token,
        reviewed: offers.map((offer) => ({
          role: offer.role,
          workspaceId: offer.workspaceId,
          favourite: offer.favourite,
          expectedRequestId: offer.expectedRequestId,
        })),
      });
      if (attemptRef.current !== attempt) return;
      if (result.outcome === 'stale_team') {
        activeTeamRef.current = result.activeTeam;
        moveTo('stale-team');
        return;
      }
      const failed = result.slots.flatMap((slot) =>
        slot.outcome === 'failed'
          ? [
              {
                role: slot.role,
                workspaceId: slot.workspaceId,
                workspaceLabel: slot.workspaceLabel,
                message: slot.reason.message,
              },
            ]
          : []
      );
      appliedRef.current = result.appliedCount;
      if (failed.length > 0) {
        setFailures(failed);
        moveTo('apply-error');
        return;
      }
      void finish(result.appliedCount, token, true, attempt);
    } catch (error) {
      if (attemptRef.current !== attempt) return;
      setFailures(
        offers.map((offer) => ({
          role: offer.role,
          workspaceId: offer.workspaceId,
          workspaceLabel: offer.workspaceLabel,
          message: errorMessage(error),
        }))
      );
      appliedRef.current = 0;
      moveTo('apply-error');
    }
  }, [applyFavourites, chatroomId, finish, moveTo, offers]);

  const startWithCurrent = useCallback(() => {
    if (phaseRef.current !== 'prompt') return;
    void finish(0, activeTeamRef.current, true, attemptRef.current);
  }, [finish]);

  const startAnyway = useCallback(() => {
    if (phaseRef.current !== 'apply-error') return;
    void finish(appliedRef.current, activeTeamRef.current, true, attemptRef.current);
  }, [finish]);

  const recheck = useCallback(() => {
    if (phaseRef.current !== 'stale-team') return;
    void runCheck('rechecking');
  }, [runCheck]);

  const cancel = useCallback(() => {
    if (
      phaseRef.current !== 'prompt' &&
      phaseRef.current !== 'apply-error' &&
      phaseRef.current !== 'stale-team'
    ) {
      return;
    }
    attemptRef.current += 1;
    clearTimer();
    moveTo('idle');
  }, [clearTimer, moveTo]);

  const dialogOpen =
    phase === 'prompt' ||
    phase === 'applying' ||
    phase === 'apply-error' ||
    phase === 'stale-team' ||
    phase === 'rechecking' ||
    (phase === 'starting' && startedFromDialog);

  return {
    phase,
    isBusy:
      phase === 'checking' ||
      phase === 'applying' ||
      phase === 'starting' ||
      phase === 'rechecking',
    requestStart,
    dialogProps: {
      open: dialogOpen,
      phase,
      offers,
      planWorkspaceCount,
      failures,
      onUseFavourites: () => void confirmFavourites(),
      onStartWithCurrent: startWithCurrent,
      onStartAnyway: startAnyway,
      onRecheck: recheck,
      onCancel: cancel,
    },
  };
}
