'use client';

import { memo } from 'react';

import { cn } from '@/lib/utils';

interface ActivityBarItemProps {
  icon: React.ReactNode;
  label: string;
  isActive: boolean;
  onClick: () => void;
  /** Count shown as an amber square at the top-right. Omitted or 0 hides it. */
  badge?: { count: number; ariaLabel: string };
  /** Small square at the top-left for a non-blocking state (Docker not ready). */
  indicator?: { tone: 'error' | 'warning'; ariaLabel: string } | null;
}

/**
 * One activity-bar button. Shared by the bar itself and feature-owned items (breakout rooms),
 * so it lives outside `ActivityBar` — a feature item importing the bar would form a cycle.
 */
export const ActivityBarItem = memo(function ActivityBarItem({
  icon,
  label,
  isActive,
  onClick,
  badge,
  indicator,
}: ActivityBarItemProps) {
  return (
    <button
      type="button"
      className={cn(
        'relative w-full h-12 flex items-center justify-center cursor-pointer transition-colors duration-100',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent',
        isActive
          ? 'text-chatroom-text-primary'
          : 'text-chatroom-text-muted hover:text-chatroom-text-primary'
      )}
      aria-label={label}
      onClick={onClick}
      title={label}
    >
      {/* Active indicator — left border accent */}
      {isActive && (
        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-6 bg-chatroom-accent" />
      )}
      {icon}
      {/* The button's aria-label already carries the indicator's meaning; the square is decorative. */}
      {indicator ? (
        <span
          data-testid="activity-item-indicator"
          aria-hidden
          className={cn(
            'absolute left-1 top-2 w-1.5 h-1.5',
            indicator.tone === 'error' ? 'bg-chatroom-status-error' : 'bg-chatroom-status-warning'
          )}
        />
      ) : null}
      {badge && badge.count > 0 ? (
        <span
          data-testid="activity-item-badge"
          aria-hidden
          className="absolute right-1 top-1.5 min-w-4 h-4 px-1 flex items-center justify-center bg-chatroom-status-warning text-chatroom-bg-primary text-[9px] font-bold tabular-nums leading-none"
        >
          {badge.count > 99 ? '99+' : badge.count}
        </span>
      ) : null}
    </button>
  );
});
