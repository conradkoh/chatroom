'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { formatRelativeTime } from '../../../workspace/components/shared';
import { BREAKOUT_RETIRED_PAGE_SIZE, useBreakoutRetiredRooms } from '../hooks/useBreakoutRooms';
import { retiredReasonCopy, type BreakoutRoomSummary } from '../lib/breakoutCopy';
import {
  BREAKOUT_SKELETON_BLOCK,
  BREAKOUT_SKELETON_ROW_DELAY,
} from '../lib/breakoutSkeletonClasses';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';

export interface BreakoutRetiredSectionProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  onOpenRoom: (chatroomId: string) => void;
}

/**
 * Retired rooms, collapsed by default. The page is skipped until the section opens, so a
 * collapsed list costs no read; `Load more` appears only while more pages exist.
 */
// fallow-ignore-next-line complexity
export function BreakoutRetiredSection({
  parentChatroomId,
  onOpenRoom,
}: BreakoutRetiredSectionProps) {
  const [open, setOpen] = useState(false);
  const paged = useBreakoutRetiredRooms(parentChatroomId, open);

  const count = paged?.results.length;
  const loading = open && (paged === undefined || paged.status === 'LoadingFirstPage');
  const empty = paged !== undefined && paged.status === 'Exhausted' && paged.results.length === 0;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        data-testid="breakout-retired-trigger"
        className="flex w-full items-center gap-2 border-t-2 border-chatroom-border px-3 py-2 text-left text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
      >
        <ChevronRight
          size={12}
          aria-hidden
          className="transition-transform data-panel-open:rotate-90"
        />
        Retired{count !== undefined ? ` (${count})` : ''}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {loading ? (
          <div
            data-testid="breakout-retired-loading"
            role="status"
            aria-busy="true"
            aria-label="Loading retired rooms"
            className="border-t border-chatroom-border"
          >
            {[0, 1].map((index) => {
              const delay = index === 1 ? (BREAKOUT_SKELETON_ROW_DELAY[1] ?? '') : '';
              return (
                <div
                  key={index}
                  aria-hidden="true"
                  className="flex min-h-12 flex-col justify-center gap-1 border-b border-chatroom-border px-3 py-2"
                >
                  <Skeleton
                    data-part="name"
                    className={`h-2.5 w-2/5 max-w-32 ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                  />
                  <Skeleton
                    data-part="meta"
                    className={`h-2 w-3/5 max-w-44 ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                  />
                </div>
              );
            })}
          </div>
        ) : null}

        {empty ? (
          <p
            data-testid="breakout-retired-empty"
            className="px-3 py-2 text-[10px] text-chatroom-text-muted"
          >
            No retired rooms.
          </p>
        ) : null}

        {paged && paged.results.length > 0 ? (
          <ul className="border-t border-chatroom-border">
            {paged.results.map((room: BreakoutRoomSummary) => (
              <li key={room.chatroomId}>
                <button
                  type="button"
                  data-testid="breakout-retired-row"
                  onClick={() => onOpenRoom(room.chatroomId)}
                  className="flex w-full min-w-0 flex-col items-start gap-0.5 px-3 py-2 text-left text-chatroom-text-muted hover:bg-chatroom-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
                >
                  <span className="w-full truncate text-[10px] font-bold uppercase tracking-wide">
                    {room.name}
                  </span>
                  <span className="w-full truncate text-[10px]">
                    {room.teamName} · {room.machineName} · {retiredReasonCopy(room.retiredReason)}{' '}
                    {formatRelativeTime(room.retiredAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {paged?.status === 'CanLoadMore' ? (
          <button
            type="button"
            data-testid="breakout-retired-load-more"
            onClick={() => paged.loadMore(BREAKOUT_RETIRED_PAGE_SIZE)}
            className="w-full border-t border-chatroom-border px-3 py-2 text-xs font-bold uppercase tracking-wider text-chatroom-text-primary hover:bg-chatroom-bg-hover"
          >
            Load more
          </button>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
