'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { TEAM_PRESETS, TEAM_STRUCTURE_IDS } from '@workspace/shared/domain/team-presets';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useChatroomTeamSwitch, type TeamSwitchRequest } from './useChatroomTeamSwitch';
import type { TeamSwitchConfirmDialogProps } from '../components/team/TeamSwitchConfirmDialog';
import type {
  TrioMigrationBusyAction,
  TrioMigrationPromptProps,
} from '../components/team/TrioMigrationPromptDialog';
import type { FeedbackDraft } from '../utils/describeAgentOperation';
import type { TrioMigrationOfferStatus } from '../utils/trioMigrationGate';

import { describeError } from '@/lib/errors';

const TRIO_V2_REQUEST: TeamSwitchRequest = {
  teamStructureId: TEAM_STRUCTURE_IDS['trio-v2'],
  teamName: TEAM_PRESETS['trio-v2'].name,
};

const DEFAULT_DISMISS_ERROR = "Couldn't save your answer.";
const MOVED_PREFIX = 'Moved to Trio v2. ';
const FAVOURITES_READY = 'Your favourite models are ready — start the team when you are ready.';

/** The standalone write that answers the prompt; it is not part of the team switch. */
type DismissPhase = 'idle' | 'dismissing' | 'error';

export interface UseTrioMigrationPromptResult {
  /** 'pending' while getTrioMigrationOffer is undefined. */
  offerStatus: TrioMigrationOfferStatus;
  promptProps: TrioMigrationPromptProps;
  /** Non-null once after a successful move; the dashboard copies it to the agent panel slot. */
  moveNotice: FeedbackDraft | null;
  clearMoveNotice: () => void;
}

/**
 * Owns the first-open Trio to Trio v2 offer: the eligibility query, the dismissal
 * mutation, the guarded switch, close-for-session state, and the post-move notice.
 */
// fallow-ignore-next-line complexity
export function useTrioMigrationPrompt({
  chatroomId,
}: {
  chatroomId: string;
}): UseTrioMigrationPromptResult {
  const chatroom = chatroomId as Id<'chatroom_rooms'>;
  const offer = useSessionQuery(api.chatrooms.getTrioMigrationOffer, { chatroomId: chatroom });
  const dismissPrompt = useSessionMutation(api.chatrooms.dismissTrioMigrationPrompt);
  const teamSwitch = useChatroomTeamSwitch({ chatroomId });

  const offerStatus: TrioMigrationOfferStatus =
    offer === undefined ? 'pending' : offer.eligible ? 'eligible' : 'ineligible';

  const [closedForSession, setClosedForSession] = useState(false);
  const [dismissPhase, setDismissPhase] = useState<DismissPhase>('idle');
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [moveNotice, setMoveNotice] = useState<FeedbackDraft | null>(null);

  const dismissingRef = useRef(false);
  const moveRequestedRef = useRef(false);
  const previousChatroomIdRef = useRef(chatroomId);

  // A chatroom change resets every local outcome and attempt.
  if (previousChatroomIdRef.current !== chatroomId) {
    previousChatroomIdRef.current = chatroomId;
    setClosedForSession(false);
    setDismissPhase('idle');
    setDismissError(null);
    setMoveNotice(null);
    dismissingRef.current = false;
    moveRequestedRef.current = false;
  }

  // A move requested from this prompt succeeded when the server offer turns ineligible.
  useEffect(() => {
    if (!moveRequestedRef.current) return;
    if (offerStatus === 'ineligible') {
      // Only a settled switch owns the notice: an unanswered prompt can turn ineligible
      // because another tab answered it or the room changed team.
      if (teamSwitch.phase !== 'idle') return;
      moveRequestedRef.current = false;
      const prefix =
        teamSwitch.feedback?.tone === 'info' ? `${teamSwitch.feedback.message} ` : MOVED_PREFIX;
      setMoveNotice({ tone: 'success', message: `${prefix}${FAVOURITES_READY}` });
      return;
    }
    if (
      offerStatus === 'eligible' &&
      teamSwitch.phase === 'idle' &&
      teamSwitch.feedback?.tone === 'error'
    ) {
      moveRequestedRef.current = false;
    }
  }, [offerStatus, teamSwitch.feedback, teamSwitch.phase]);

  const closeForSession = useCallback(() => {
    setClosedForSession(true);
  }, []);

  const clearMoveNotice = useCallback(() => setMoveNotice(null), []);

  const handleMove = useCallback(() => {
    if (dismissingRef.current || teamSwitch.phase !== 'idle') return;
    setDismissError(null);
    moveRequestedRef.current = true;
    teamSwitch.requestSwitch(TRIO_V2_REQUEST);
  }, [teamSwitch]);

  const handleDismiss = useCallback(() => {
    if (dismissingRef.current || teamSwitch.phase !== 'idle') return;
    dismissingRef.current = true;
    moveRequestedRef.current = false;
    teamSwitch.dismissFeedback();
    setDismissError(null);
    setDismissPhase('dismissing');
    void dismissPrompt({ chatroomId: chatroom })
      .then(() => setDismissPhase('idle'))
      .catch((error: unknown) => {
        setDismissError(describeError(error, { fallback: DEFAULT_DISMISS_ERROR }).message);
        setDismissPhase('error');
      })
      .finally(() => {
        dismissingRef.current = false;
      });
  }, [chatroom, dismissPrompt, teamSwitch]);

  const confirmDialogProps = useMemo<TeamSwitchConfirmDialogProps>(
    () => ({
      ...teamSwitch.dialogProps,
      onCancel: () => {
        moveRequestedRef.current = false;
        teamSwitch.dialogProps.onCancel();
      },
    }),
    [teamSwitch.dialogProps]
  );

  const dismissing = dismissPhase === 'dismissing';
  const locked = teamSwitch.phase !== 'idle' || dismissing;
  const busyAction: TrioMigrationBusyAction | null = dismissing
    ? 'dismiss'
    : teamSwitch.isBusy
      ? 'move'
      : null;
  const errorMessage =
    dismissError ??
    (teamSwitch.feedback?.tone === 'error' ? (teamSwitch.feedback.message ?? null) : null);

  return {
    offerStatus,
    promptProps: {
      open: offerStatus === 'eligible' && !closedForSession,
      errorMessage,
      busyAction,
      locked,
      confirmDialogProps,
      onMove: handleMove,
      onDismiss: handleDismiss,
      onClose: closeForSession,
    },
    moveNotice,
    clearMoveNotice,
  };
}
