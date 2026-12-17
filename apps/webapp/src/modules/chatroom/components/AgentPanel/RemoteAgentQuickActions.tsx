'use client';

import { Loader2, Play, RefreshCw, Square } from 'lucide-react';
import { memo, type RefObject } from 'react';

import { cn } from '@/lib/utils';

export interface RemoteAgentQuickActionsProps {
  hasRunningAgents: boolean;
  canStop: boolean;
  isStopping?: boolean;
  onStart?: () => void;
  onStop?: () => void;
  onRestart?: () => void;
  disabled?: boolean;
  isStarting?: boolean;
  /** Receives the Start button element so the favourites dialog can return focus to it. */
  startButtonRef?: RefObject<HTMLButtonElement | null>;
}

const baseBtn =
  'w-5 h-5 flex items-center justify-center flex-shrink-0 rounded-none transition-colors disabled:pointer-events-none';

export const RemoteAgentQuickActions = memo(function RemoteAgentQuickActions({
  hasRunningAgents,
  canStop,
  onStart,
  onStop,
  onRestart,
  disabled = false,
  isStarting = false,
  isStopping = false,
  startButtonRef,
}: RemoteAgentQuickActionsProps) {
  const treatAsRunning = hasRunningAgents;
  const startEnabled = !treatAsRunning && !disabled && !!onStart && !isStopping;
  const stopEnabled = canStop && !disabled && !!onStop && !isStopping;
  const restartEnabled = treatAsRunning && !disabled && !!onRestart && !isStopping;

  const inactiveClass = 'text-chatroom-text-muted opacity-40';

  return (
    <div
      className="flex items-center justify-between w-[4.5rem] flex-shrink-0"
      data-testid="remote-agent-quick-actions"
    >
      <button
        ref={startButtonRef}
        type="button"
        onClick={onStart}
        disabled={!startEnabled || isStarting}
        aria-busy={isStarting}
        title="Start agents"
        aria-label="Start agents"
        className={cn(
          baseBtn,
          startEnabled && 'enabled:cursor-pointer',
          startEnabled
            ? 'text-chatroom-status-info hover:text-chatroom-status-info/80 hover:bg-chatroom-status-info/10'
            : inactiveClass
        )}
      >
        <Play size={10} fill="currentColor" />
      </button>
      <button
        type="button"
        onClick={onStop}
        disabled={!stopEnabled}
        aria-busy={isStopping}
        title="Stop agents"
        aria-label="Stop agents"
        className={cn(
          baseBtn,
          stopEnabled && 'enabled:cursor-pointer',
          stopEnabled
            ? 'text-chatroom-status-error hover:text-chatroom-status-error/80 hover:bg-chatroom-status-error/10'
            : inactiveClass
        )}
      >
        {isStopping ? (
          <Loader2 size={10} className="animate-spin motion-reduce:animate-none" />
        ) : (
          <Square size={8} fill="currentColor" />
        )}
      </button>
      <button
        type="button"
        onClick={onRestart}
        disabled={!restartEnabled}
        title="Restart agents"
        aria-label="Restart agents"
        className={cn(
          baseBtn,
          restartEnabled && 'enabled:cursor-pointer',
          restartEnabled
            ? 'text-chatroom-status-info hover:text-chatroom-status-info/80 hover:bg-chatroom-status-info/10'
            : inactiveClass
        )}
      >
        <RefreshCw size={10} />
      </button>
    </div>
  );
});
