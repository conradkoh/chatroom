'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useCallback, useId, useState, type RefObject } from 'react';

import type { EphemeralChildRowDensity } from './EphemeralChildRow';
import {
  EPHEMERAL_ARCHIVED_LABEL,
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CHILD_FEEDBACK,
  EPHEMERAL_CLEANUP_RECOVERY,
  EPHEMERAL_CLEANUP_RETRY_LABEL,
  lookupCleanupFailure,
} from './ephemeralCopy';
import type { EphemeralChild } from './types';

import { InlineFeedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';

const DENSITY = {
  nested: {
    container: 'px-3 pb-2 pt-1.5',
    heading:
      'flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-widest text-chatroom-status-warning',
    item: 'py-1.5',
    nameRow: 'flex min-w-0 items-center gap-1.5',
    name: 'min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary',
    archived: 'shrink-0 text-[9px] font-bold uppercase tracking-wide text-chatroom-text-muted',
    reason: 'mt-0.5 text-[10px] leading-snug text-chatroom-text-muted line-clamp-2',
    button:
      'mt-1 inline-flex h-6 items-center justify-center gap-1 border border-chatroom-border px-2 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-colors hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover',
    icon: 10,
  },
  panel: {
    container: 'px-4 pb-3 pt-2',
    heading:
      'flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-chatroom-status-warning',
    item: 'py-2',
    nameRow: 'flex min-w-0 items-center gap-2',
    name: 'min-w-0 flex-1 truncate text-[13px] font-bold text-chatroom-text-primary',
    archived: 'shrink-0 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted',
    reason: 'mt-0.5 text-[11px] leading-snug text-chatroom-text-muted line-clamp-2',
    button:
      'mt-2 inline-flex h-11 items-center justify-center gap-1.5 border border-chatroom-border px-4 text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-colors hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover',
    icon: 14,
  },
  listing: {
    container: 'px-3 pb-2 pt-2',
    heading:
      'flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-chatroom-status-warning',
    item: 'py-2',
    nameRow: 'flex min-w-0 items-center gap-2',
    name: 'min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary',
    archived: 'shrink-0 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted',
    reason: 'mt-0.5 text-xs leading-4 text-chatroom-text-muted line-clamp-2',
    button:
      'mt-2 inline-flex min-h-11 items-center justify-center gap-1.5 border border-chatroom-border px-3 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-colors hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover',
    icon: 14,
  },
} as const;

export interface EphemeralCleanupRecoveryProps {
  items: readonly EphemeralChild[];
  density: EphemeralChildRowDensity;
  /** Parent row, card, or sheet Close button. Focus returns here after an accepted retry. */
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
}

function CleanupRecoveryItem({
  child,
  density,
  fallbackFocus,
}: {
  child: EphemeralChild;
  density: EphemeralChildRowDensity;
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
}) {
  const styles = DENSITY[density];
  const retryCleanup = useSessionMutation(api.chatrooms.retryEphemeralArchiveCleanup);
  const { feedback, error, clear } = useFeedback();
  const [isRetrying, setIsRetrying] = useState(false);
  const reasonId = useId();
  const name = child.name || EPHEMERAL_CHILD_FALLBACK_NAME;
  const reason = lookupCleanupFailure(child.deleteError);

  const handleRetry = useCallback(() => {
    if (isRetrying) return;
    clear();
    setIsRetrying(true);
    void retryCleanup({ chatroomId: child.chatroomId })
      .then(() => {
        fallbackFocus?.current?.focus();
      })
      .catch(() => {
        error(EPHEMERAL_CHILD_FEEDBACK.cleanupRetryFailed);
      })
      .finally(() => setIsRetrying(false));
  }, [child.chatroomId, clear, error, fallbackFocus, isRetrying, retryCleanup]);

  return (
    <li
      data-testid="ephemeral-cleanup-recovery-item"
      data-chatroom-id={child.chatroomId}
      className={styles.item}
    >
      <div className={styles.nameRow}>
        <span data-testid="ephemeral-cleanup-name" className={styles.name}>
          {name}
        </span>
        <span className={styles.archived}>{EPHEMERAL_ARCHIVED_LABEL}</span>
      </div>
      <p data-testid="ephemeral-cleanup-reason" id={reasonId} className={styles.reason}>
        {reason}
      </p>
      <button
        type="button"
        data-testid="ephemeral-cleanup-retry"
        aria-label={`${EPHEMERAL_CLEANUP_RETRY_LABEL} for ${name}`}
        aria-describedby={reasonId}
        aria-busy={isRetrying}
        aria-disabled={isRetrying}
        onClick={handleRetry}
        className={`${styles.button} ${isRetrying ? 'opacity-50 cursor-wait' : ''}`}
      >
        {isRetrying && (
          <Loader2
            size={styles.icon}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        )}
        {EPHEMERAL_CLEANUP_RETRY_LABEL}
      </button>
      <InlineFeedback
        feedback={feedback}
        variant="text"
        data-testid="ephemeral-cleanup-feedback"
        className="mt-1"
      />
    </li>
  );
}

export function EphemeralCleanupRecovery({
  items,
  density,
  fallbackFocus,
}: EphemeralCleanupRecoveryProps) {
  if (items.length === 0) return null;
  const styles = DENSITY[density];
  return (
    <div
      role="group"
      aria-label={EPHEMERAL_CLEANUP_RECOVERY.groupLabel}
      data-testid="ephemeral-cleanup-recovery"
      data-density={density}
      className={styles.container}
    >
      <p className={styles.heading}>
        <AlertTriangle size={styles.icon} aria-hidden />
        {EPHEMERAL_CLEANUP_RECOVERY.heading}
      </p>
      <ul className="flex flex-col divide-y divide-chatroom-border">
        {items.map((child) => (
          <CleanupRecoveryItem
            key={child.chatroomId}
            child={child}
            density={density}
            fallbackFocus={fallbackFocus}
          />
        ))}
      </ul>
    </div>
  );
}
