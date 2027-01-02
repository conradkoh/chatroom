import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from './ui/button';
import { SHELL_COPY } from '../../shared/shell-contract';

type CopyState = 'idle' | 'copied' | 'failed';

type Props = {
  text: string;
  label: string;
  variant?: 'outline' | 'default';
};

export function CopyCommandButton({ text, label, variant = 'outline' }: Props) {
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
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Button
        type="button"
        variant={variant}
        size="sm"
        className="h-7 shrink-0 px-2"
        onClick={() => void handleCopy()}
      >
        {copyState === 'copied' ? (
          <Check className="size-3.5" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
        {copyState === 'copied' ? SHELL_COPY.copied : label}
      </Button>
      {copyState === 'failed' && (
        <p role="alert" className="text-xs font-medium text-chatroom-status-error">
          {SHELL_COPY.copyFailed}
        </p>
      )}
    </div>
  );
}
