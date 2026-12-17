'use client';

import { Square, RefreshCw } from 'lucide-react';

interface StopRestartButtonsProps {
  active: boolean;
  onStop: () => void;
  onRestart: () => void;
  /** 'labeled' = text+icon (OutputPanel/CommandOutputPanel); 'icon' = icon-only (ProcessList) */
  variant?: 'labeled' | 'icon';
  className?: string;
}

export function StopRestartButtons({
  active,
  onStop,
  onRestart,
  variant = 'labeled',
  className = '',
}: StopRestartButtonsProps) {
  if (variant === 'icon') {
    return (
      <div className={`flex items-center gap-1 flex-shrink-0 ${className}`}>
        <button
          type="button"
          onClick={onStop}
          disabled={!active}
          className="p-1.5 text-chatroom-status-error hover:bg-chatroom-status-error/10 rounded-none transition-colors min-w-[32px] min-h-[32px] flex items-center justify-center disabled:opacity-40 disabled:pointer-events-none"
          title="Stop"
          aria-label="Stop"
        >
          <Square size={10} fill="currentColor" />
        </button>
        <button
          type="button"
          onClick={onRestart}
          className="p-1.5 text-chatroom-status-info hover:bg-chatroom-status-info/10 rounded-none transition-colors min-w-[32px] min-h-[32px] flex items-center justify-center"
          title="Restart"
          aria-label="Restart"
        >
          <RefreshCw size={14} />
        </button>
      </div>
    );
  }

  return (
    <div className={`flex items-center gap-1 flex-shrink-0 ${className}`}>
      <button
        type="button"
        onClick={onStop}
        disabled={!active}
        className="flex items-center gap-1 px-2 py-1 text-xs font-bold uppercase tracking-wider text-chatroom-status-error hover:bg-chatroom-status-error/10 transition-colors disabled:opacity-40 disabled:pointer-events-none"
      >
        <Square size={10} fill="currentColor" />
        Stop
      </button>
      <button
        type="button"
        onClick={onRestart}
        className="flex items-center gap-1 px-2 py-1 text-xs font-bold uppercase tracking-wider text-chatroom-status-info hover:bg-chatroom-status-info/10 transition-colors"
      >
        <RefreshCw size={12} />
        Restart
      </button>
    </div>
  );
}
