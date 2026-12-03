'use client';

import { ScanText } from 'lucide-react';
import { memo, type RefObject } from 'react';

import { cn } from '@/lib/utils';

export interface PromptRecordButtonProps {
  onClick: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
  className?: string | undefined;
}

/**
 * The single "View system prompt" control used by both surfaces. A real
 * `<button type="button">` so Enter and Space activate it for free; the visible
 * text is also its accessible name.
 */
export const PromptRecordButton = memo(function PromptRecordButton({
  onClick,
  buttonRef,
  className,
}: PromptRecordButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="view-system-prompt"
      onClick={onClick}
      title="View the system prompt and handoff template recorded for this delivery"
      className={cn(
        'inline-flex h-7 max-w-full items-center gap-1.5 border border-chatroom-border bg-chatroom-bg-secondary px-2',
        'text-[10px] font-bold uppercase tracking-wide text-chatroom-text-secondary',
        'transition-colors motion-reduce:transition-none',
        'hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
        'active:opacity-80',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent',
        className
      )}
    >
      <ScanText size={12} aria-hidden="true" className="shrink-0" />
      <span className="truncate">View system prompt</span>
    </button>
  );
});
