import { Check, Copy, SquareTerminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from './ui/button';
import { DAEMON_START_COMMAND, SHELL_COPY } from '../../shared/shell-contract';

type CopyState = 'idle' | 'copied' | 'failed';

export function DaemonStartGuidance() {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(DAEMON_START_COMMAND);
      setCopyState('copied');
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <div className="w-full border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-left">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
        <SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />
        Start the daemon
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <code className="select-all font-mono text-xs font-bold text-chatroom-text-primary">
          {DAEMON_START_COMMAND}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 shrink-0 px-2"
          onClick={() => void handleCopy()}
        >
          {copyState === 'copied' ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
          {copyState === 'copied' ? SHELL_COPY.copied : SHELL_COPY.copyCommand}
        </Button>
      </div>
      {copyState === 'failed' && (
        <p role="alert" className="mt-1.5 text-xs font-medium text-chatroom-status-error">
          {SHELL_COPY.copyFailed}
        </p>
      )}
      <p className="mt-1.5 text-xs text-chatroom-text-secondary">{SHELL_COPY.daemonGuidance}</p>
    </div>
  );
}
