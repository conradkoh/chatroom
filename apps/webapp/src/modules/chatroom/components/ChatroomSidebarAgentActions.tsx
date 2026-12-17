'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { Loader2, Play, RefreshCw, Square } from 'lucide-react';
import React, { memo, useCallback, useRef, useState } from 'react';

import { StartWithFavoritesDialog } from '../features/machine-config/components/StartWithFavoritesDialog';
import { runStartAndReport } from '../features/machine-config/favouritesCheckCopy';
import {
  useStartAgentsWithFavorites,
  type StartFavoritesCheckFailure,
} from '../features/machine-config/hooks/useStartAgentsWithFavorites';
import { useChatroomAgentOperations } from '../hooks/useChatroomAgentOperations';
import {
  describeAgentOperation,
  type FeedbackDraft,
  type ReportFeedback,
} from '../utils/describeAgentOperation';

type ChatroomId = Id<'chatroom_rooms'>;

/** `compact` is the sidebar row (20px), `listing` the /app listing row (28px), `comfortable` the mobile sheet row (44px). */
export type AgentControlSize = 'compact' | 'listing' | 'comfortable';

/**
 * Control box and icon sizes only. Colours, labels and behaviour stay in the
 * button components, so all densities share one behaviour.
 */
const CONTROL = {
  compact: {
    button: 'w-5 h-5 flex items-center justify-center flex-shrink-0 rounded-none transition-colors',
    stopIcon: 8,
    runIcon: 10,
    busyIcon: 10,
  },
  listing: {
    button: 'w-7 h-7 flex items-center justify-center flex-shrink-0 rounded-none transition-colors',
    stopIcon: 12,
    runIcon: 14,
    busyIcon: 14,
  },
  comfortable: {
    button:
      'w-11 h-11 flex items-center justify-center flex-shrink-0 rounded-none transition-colors',
    stopIcon: 12,
    runIcon: 14,
    busyIcon: 14,
  },
} as const;

interface ChatroomSidebarAgentActionsProps {
  chatroomId: string;
  canStop: boolean;
  showStart: boolean;
  isRunning: boolean;
  report: ReportFeedback;
  size?: AgentControlSize;
}

interface AgentActionButtonsProps {
  canStop: boolean;
  showStart: boolean;
  isRunning: boolean;
  isSubmittingStop: boolean;
  isStarting: boolean;
  startTitle: string;
  isRestarting: boolean;
  onStop: (event: React.MouseEvent) => void;
  onStart: (event: React.MouseEvent) => void;
  onRestart: (event: React.MouseEvent) => void;
  startButtonRef: React.RefObject<HTMLButtonElement | null>;
  size: AgentControlSize;
}

async function stopAgentsAndCommands(
  chatroomId: ChatroomId,
  stopAgents: (id: ChatroomId) => Promise<unknown>,
  stopAllCommandRuns: (args: { chatroomId: ChatroomId }) => Promise<unknown>
): Promise<string[]> {
  const [agentStop, commandStop] = await Promise.allSettled([
    Promise.resolve().then(() => stopAgents(chatroomId)),
    Promise.resolve().then(() => stopAllCommandRuns({ chatroomId })),
  ]);
  return [
    agentStop.status === 'rejected' ? `Agents: ${String(agentStop.reason)}` : null,
    commandStop.status === 'rejected' ? `Command runs: ${String(commandStop.reason)}` : null,
  ].filter((failure): failure is string => failure !== null);
}

function StopButton({
  isSubmittingStop,
  onStop,
  size,
}: Pick<AgentActionButtonsProps, 'isSubmittingStop' | 'onStop' | 'size'>) {
  return (
    <button
      onClick={onStop}
      title="Stop agents and command runs"
      aria-label="Stop agents and command runs"
      aria-busy={isSubmittingStop}
      type="button"
      disabled={isSubmittingStop}
      className={`${CONTROL[size].button} text-chatroom-status-error hover:text-chatroom-status-error/80 hover:bg-chatroom-status-error/10`}
    >
      <Square size={CONTROL[size].stopIcon} fill="currentColor" />
    </button>
  );
}

function StartButton({
  isStarting,
  startTitle,
  onStart,
  startButtonRef,
  size,
}: Pick<
  AgentActionButtonsProps,
  'isStarting' | 'startTitle' | 'onStart' | 'startButtonRef' | 'size'
>) {
  return (
    <button
      ref={startButtonRef}
      onClick={onStart}
      title={startTitle}
      aria-label="Start agents"
      aria-busy={isStarting}
      disabled={isStarting}
      className={`${CONTROL[size].button} text-chatroom-status-info hover:text-chatroom-status-info/80 hover:bg-chatroom-status-info/10 disabled:opacity-50 disabled:pointer-events-none`}
    >
      {isStarting ? (
        <Loader2
          size={CONTROL[size].busyIcon}
          className="animate-spin motion-reduce:animate-none"
        />
      ) : (
        <Play size={CONTROL[size].runIcon} fill="currentColor" />
      )}
    </button>
  );
}

function RestartButton({
  isRestarting,
  isSubmittingStop,
  onRestart,
  size,
}: Pick<AgentActionButtonsProps, 'isRestarting' | 'isSubmittingStop' | 'onRestart' | 'size'>) {
  return (
    <button
      onClick={onRestart}
      title="Restart agents"
      aria-label="Restart agents"
      aria-busy={isRestarting}
      type="button"
      disabled={isRestarting || isSubmittingStop}
      className={`${CONTROL[size].button} text-chatroom-status-info hover:text-chatroom-status-info/80 hover:bg-chatroom-status-info/10 disabled:opacity-50 disabled:pointer-events-none`}
    >
      {isRestarting ? (
        <Loader2
          size={CONTROL[size].busyIcon}
          className="animate-spin motion-reduce:animate-none"
        />
      ) : (
        <RefreshCw size={CONTROL[size].runIcon} />
      )}
    </button>
  );
}

function AgentActionButtons({
  canStop,
  showStart,
  isRunning,
  isSubmittingStop,
  isStarting,
  startTitle,
  isRestarting,
  onStop,
  onStart,
  onRestart,
  startButtonRef,
  size,
}: AgentActionButtonsProps) {
  return (
    <>
      {canStop && <StopButton isSubmittingStop={isSubmittingStop} onStop={onStop} size={size} />}
      {showStart && (
        <StartButton
          isStarting={isStarting}
          startTitle={startTitle}
          onStart={onStart}
          startButtonRef={startButtonRef}
          size={size}
        />
      )}
      {isRunning && (
        <RestartButton
          isRestarting={isRestarting}
          isSubmittingStop={isSubmittingStop}
          onRestart={onRestart}
          size={size}
        />
      )}
    </>
  );
}

function stopFeedback(failures: string[]): FeedbackDraft | null {
  return failures.length > 0
    ? { tone: 'error', title: 'Failed to stop agents', items: failures }
    : null;
}

function runSidebarAgentAction(
  event: React.MouseEvent,
  setBusy: React.Dispatch<React.SetStateAction<boolean>>,
  report: ReportFeedback,
  action: () => Promise<FeedbackDraft | null>,
  fallbackMessage: string
) {
  event.stopPropagation();
  event.preventDefault();
  report(null);
  setBusy(true);
  return action()
    .then((draft) => report(draft))
    .catch((error) => {
      report({ tone: 'error', message: error instanceof Error ? error.message : fallbackMessage });
    })
    .finally(() => setBusy(false));
}
export const ChatroomSidebarAgentActions = memo(function ChatroomSidebarAgentActions({
  chatroomId,
  canStop,
  showStart,
  isRunning,
  report,
  size = 'compact',
}: ChatroomSidebarAgentActionsProps) {
  const { startAgents, stopAgents, restartAgents } = useChatroomAgentOperations();
  const startButtonRef = useRef<HTMLButtonElement>(null);
  const stopAllCommandRuns = useSessionMutation(api.commands.stopAllCommandRunsForChatroom);
  const [isSubmittingStop, setIsSubmittingStop] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const id = chatroomId as ChatroomId;

  // Runs after the favourites check resolves or is skipped. The hook controller does not catch errors, so `runStartAndReport` reports them.
  const start = useCallback(
    async ({
      appliedCount,
      expectedTeam,
      checkFailure,
    }: {
      appliedCount: number;
      expectedTeam?: Parameters<typeof startAgents>[1];
      checkFailure?: StartFavoritesCheckFailure;
    }) => {
      await runStartAndReport(
        () => startAgents(id, expectedTeam),
        appliedCount,
        report,
        checkFailure
      );
    },
    [id, report, startAgents]
  );
  const { phase, isBusy, requestStart, dialogProps } = useStartAgentsWithFavorites({
    chatroomId,
    onAttemptStart: () => report(null),
    start,
  });

  const handleStop = useCallback(
    (event: React.MouseEvent) =>
      runSidebarAgentAction(
        event,
        setIsSubmittingStop,
        report,
        async () => stopFeedback(await stopAgentsAndCommands(id, stopAgents, stopAllCommandRuns)),
        'Failed to stop agents'
      ),
    [id, report, stopAgents, stopAllCommandRuns]
  );

  const handleStart = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
      requestStart();
    },
    [requestStart]
  );

  const handleRestart = useCallback(
    (event: React.MouseEvent) =>
      runSidebarAgentAction(
        event,
        setIsRestarting,
        report,
        async () => describeAgentOperation(await restartAgents(id), 'restart'),
        'Failed to restart agents'
      ),
    [id, report, restartAgents]
  );

  return (
    <>
      <AgentActionButtons
        canStop={canStop}
        showStart={showStart}
        isRunning={isRunning}
        isSubmittingStop={isSubmittingStop}
        isStarting={isBusy}
        startTitle={
          phase === 'checking' ? 'Checking favourite models…' : 'Start with last configuration'
        }
        isRestarting={isRestarting}
        onStop={handleStop}
        onStart={handleStart}
        onRestart={handleRestart}
        startButtonRef={startButtonRef}
        size={size}
      />
      <StartWithFavoritesDialog {...dialogProps} finalFocusRef={startButtonRef} />
    </>
  );
});
