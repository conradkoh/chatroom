'use client';

import { memo } from 'react';

import { TimelineMessageRoute, TimelineMessageTypeBadge } from './TimelineMessageIdentity';
import { TIMELINE_MESSAGE_HEADER_STICKY } from './timelineRowStyles';
import type { Message } from '../../types/message';

import { cn } from '@/lib/utils';

/**
 * The single header row shared by collapsible, eager and document rows. Keeping one
 * component guarantees identical identity attributes and layout in all of them.
 * `flush` drops the bottom margin so a collapsible row's summary bar sits directly
 * under the header.
 */
export const TimelineTeamMessageHeader = memo(function TimelineTeamMessageHeader({
  message,
  flush = false,
}: {
  message: Message;
  flush?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-1.5',
        !flush && 'mb-2',
        TIMELINE_MESSAGE_HEADER_STICKY
      )}
      data-testid="timeline-message-header"
    >
      <div className="flex items-center flex-wrap gap-y-1 gap-x-1.5 min-w-0 empty:hidden">
        <TimelineMessageTypeBadge type={message.type} documentKind={message.documentKind} />
      </div>
      <div
        className="ml-auto flex items-center justify-end flex-wrap gap-x-1.5 gap-y-1 min-w-0"
        data-testid="timeline-message-header-route"
      >
        <TimelineMessageRoute
          senderRole={message.senderRole}
          targetRole={message.targetRole}
          sourcePlatform={message.sourcePlatform}
        />
      </div>
    </div>
  );
});
