'use client';

import { RotateCcw } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * Presentational session-policy button for the scheduled-prompt sidebar row.
 * The caller owns the mutation and passes the pending flag.
 */

const BUTTON_BASE_CLASS =
  'p-1.5 rounded transition-colors cursor-pointer disabled:cursor-default disabled:opacity-50';

function sessionButtonTitle(isNewSession: boolean): string {
  return isNewSession
    ? 'New session enabled — click to disable.'
    : 'New session disabled — click to enable.';
}

function sessionButtonClass(isNewSession: boolean, compact: boolean): string {
  if (isNewSession) return cn(BUTTON_BASE_CLASS, 'text-yellow-500 dark:text-yellow-400');
  if (compact) return cn(BUTTON_BASE_CLASS, 'text-muted-foreground');
  return cn(BUTTON_BASE_CLASS, 'text-chatroom-text-muted hover:bg-chatroom-bg-hover');
}

export interface SessionPolicyButtonProps {
  isNewSession: boolean;
  pending: boolean;
  onToggle: () => void;
  testId: string;
  /**
   * Compact work-queue rows use a flatter muted icon (no hover fill) for the
   * not-new state; the default keeps the hoverable chatroom muted style.
   */
  compact?: boolean;
}

export function SessionPolicyButton({
  isNewSession,
  pending,
  onToggle,
  testId,
  compact = false,
}: SessionPolicyButtonProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={isNewSession}
      aria-label="Start in new session"
      aria-busy={pending || undefined}
      disabled={pending}
      title={sessionButtonTitle(isNewSession)}
      onClick={onToggle}
      className={sessionButtonClass(isNewSession, compact)}
    >
      <RotateCcw size={14} aria-hidden />
    </button>
  );
}
