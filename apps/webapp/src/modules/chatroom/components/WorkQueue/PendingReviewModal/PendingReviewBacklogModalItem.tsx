import { type BacklogItem, getScoringBadge } from '../../backlog';
import { formatRelativeTime } from '../utils';
import { WorkQueuePreviewText } from '../WorkQueuePreviewText';

import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface PendingReviewBacklogModalItemProps {
  item: BacklogItem;
  onClick: () => void;
}

export function PendingReviewBacklogModalItem({
  item,
  onClick,
}: PendingReviewBacklogModalItemProps) {
  const relativeTime = item.updatedAt ? formatRelativeTime(item.updatedAt) : '';

  return (
    <div
      className="flex items-start gap-3 p-3 hover:bg-chatroom-bg-hover transition-colors cursor-pointer group border-b border-chatroom-border last:border-b-0"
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
      {/* Review Badge */}
      <span
        className={`flex-shrink-0 px-1.5 py-0.5 ${chatroomLabelClassName} bg-chatroom-status-purple/15 text-chatroom-status-purple`}
      >
        Review
      </span>

      {/* Scoring badges */}
      {(item.complexity || item.value || item.priority !== undefined) && (
        <div className="flex-shrink-0 flex items-center gap-1">
          {item.priority !== undefined && (
            <span
              className={`px-1 py-0.5 ${chatroomLabelClassName} bg-chatroom-accent/15 text-chatroom-accent`}
            >
              P:{item.priority}
            </span>
          )}
          {item.complexity && (
            <span
              className={`px-1 py-0.5 ${chatroomLabelClassName} ${getScoringBadge('complexity', item.complexity).classes}`}
            >
              {getScoringBadge('complexity', item.complexity).label}
            </span>
          )}
          {item.value && (
            <span
              className={`px-1 py-0.5 ${chatroomLabelClassName} ${getScoringBadge('value', item.value).classes}`}
            >
              {getScoringBadge('value', item.value).label}
            </span>
          )}
        </div>
      )}

      <WorkQueuePreviewText content={item.content} className="flex-1 min-w-0" />

      {/* Relative Time */}
      <span className="flex-shrink-0 text-[10px] text-chatroom-text-muted">{relativeTime}</span>
    </div>
  );
}
