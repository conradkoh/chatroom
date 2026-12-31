'use client';

import { Pencil } from 'lucide-react';
import type { Ref } from 'react';

import { inlineEditableTitlePencilButtonClassName } from './inline-editable-title-styles';

import { cn } from '@/lib/utils';

interface InlineEditableTitleDisplayProps {
  value: string;
  displayClassName: string;
  containerClassName?: string;
  editButtonTitle: string;
  onStartEdit: () => void;
  /** Render the whole display as one button. Default false keeps the passive span + pencil button. */
  clickableDisplay?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}

export function InlineEditableTitleDisplay({
  value,
  displayClassName,
  containerClassName,
  editButtonTitle,
  onStartEdit,
  clickableDisplay = false,
  buttonRef,
}: InlineEditableTitleDisplayProps) {
  if (clickableDisplay) {
    return (
      <button
        ref={buttonRef}
        type="button"
        onClick={onStartEdit}
        title={value}
        aria-label={editButtonTitle}
        className={cn(
          'flex w-fit max-w-full self-start min-w-0 items-center gap-1.5 px-1.5 py-1 text-left cursor-pointer',
          'border border-transparent bg-transparent transition-colors duration-100',
          'hover:bg-chatroom-bg-hover hover:border-chatroom-border',
          'focus-visible:outline-none focus-visible:bg-chatroom-bg-hover focus-visible:border-chatroom-border-strong',
          containerClassName
        )}
      >
        <span className={cn(displayClassName, 'min-w-0')}>{value}</span>
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-chatroom-text-muted">
          <Pencil size={12} aria-hidden />
        </span>
      </button>
    );
  }
  return (
    <div className={cn('flex items-center gap-2', containerClassName)}>
      <span className={displayClassName} title={value}>
        {value}
      </span>
      <button
        ref={buttonRef}
        type="button"
        className={inlineEditableTitlePencilButtonClassName}
        onClick={onStartEdit}
        title={editButtonTitle}
        aria-label={editButtonTitle}
      >
        <Pencil size={12} />
      </button>
    </div>
  );
}
