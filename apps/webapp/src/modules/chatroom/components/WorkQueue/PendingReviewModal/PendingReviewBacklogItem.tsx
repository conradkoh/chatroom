import { ChevronRight } from 'lucide-react';

import { breakoutClaimLabel } from '../../../features/breakout-rooms/lib/breakoutCopy';
import { type BacklogItem, getScoringBadge } from '../../backlog';
import { formatRelativeTime } from '../utils';
import { WorkQueuePreviewText } from '../WorkQueuePreviewText';

export interface PendingReviewBacklogItemProps {
  item: BacklogItem;
  onClick: () => void;
}

export function PendingReviewBacklogItem({ item, onClick }: PendingReviewBacklogItemProps) {
  const relativeTime = formatRelativeTime(item.updatedAt);

  return (
    <div
      className="flex items-center gap-2 p-2 border-b border-chatroom-border last:border-b-0 hover:bg-chatroom-bg-hover transition-colors cursor-pointer group"
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {/* Review Badge - Purple/Violet for visual distinction */}
      <span className="flex-shrink-0 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide bg-violet-500/15 text-violet-500 dark:bg-violet-400/15 dark:text-violet-400">
        Review
      </span>

      {/* Scoring badges */}
      {(item.complexity || item.value || item.priority !== undefined) && (
        <div className="flex-shrink-0 flex items-center gap-1">
          {item.priority !== undefined && (
            <span className="px-1 py-0.5 text-[8px] font-bold bg-chatroom-accent/15 text-chatroom-accent">
              P:{item.priority}
            </span>
          )}
          {item.complexity && (
            <span
              className={`px-1 py-0.5 text-[8px] font-bold ${getScoringBadge('complexity', item.complexity).classes}`}
            >
              {getScoringBadge('complexity', item.complexity).label}
            </span>
          )}
          {item.value && (
            <span
              className={`px-1 py-0.5 text-[8px] font-bold ${getScoringBadge('value', item.value).classes}`}
            >
              {getScoringBadge('value', item.value).label}
            </span>
          )}
        </div>
      )}

      <WorkQueuePreviewText content={item.content} className="flex-1 min-w-0" />

      {item.breakoutClaim ? (
        <span
          data-testid="backlog-pending-review-breakout-claim"
          className="max-w-[35%] shrink-0 truncate text-[10px] text-chatroom-text-secondary"
        >
          {breakoutClaimLabel(item.breakoutClaim.roomName)}
        </span>
      ) : null}

      {/* Relative Time */}
      <span className="flex-shrink-0 text-[10px] text-chatroom-text-muted">{relativeTime}</span>

      {/* Arrow to indicate clickable */}
      <ChevronRight
        size={14}
        className="flex-shrink-0 text-chatroom-text-muted opacity-0 group-hover:opacity-100 transition-all"
      />
    </div>
  );
}
