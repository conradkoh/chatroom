'use client';

import {
  BREAKOUT_SKELETON_BLOCK,
  BREAKOUT_SKELETON_ROW_DELAY,
} from '../lib/breakoutSkeletonClasses';
import { BREAKOUT_STATUS_DOT_BASE } from '../lib/breakoutStatusDisplay';

import { Skeleton } from '@/components/ui/skeleton';

/**
 * Placeholder widths, one per row. Loaded names and meta lines vary in length, so three identical
 * bars read as a table; these read as three rooms without claiming any data.
 */
const LOADING_ROWS = [
  { name: 'w-2/5 max-w-36', meta: 'w-3/5 max-w-52', status: 'w-14' },
  { name: 'w-1/2 max-w-44', meta: 'w-1/2 max-w-40', status: 'w-16' },
  { name: 'w-1/3 max-w-28', meta: 'w-2/3 max-w-56', status: 'w-12' },
] as const;

/**
 * Initial list load: three placeholder rows that mirror `BreakoutRoomListItem`. The row box model
 * (`min-h-12` + `px-3 py-2` + the 1px `border-b` on the `li`) must stay identical to that file —
 * 49px — or the list jumps when the query answers. No props: the count is unknown by definition.
 */
export function BreakoutRoomsLoadingState() {
  return (
    <ul
      data-testid="breakout-rooms-loading"
      role="status"
      aria-busy="true"
      aria-label="Loading breakout rooms"
      className="border-t-2 border-chatroom-border"
    >
      {LOADING_ROWS.map((row, index) => {
        const delay = BREAKOUT_SKELETON_ROW_DELAY[index] ?? '';
        return (
          <li
            key={index}
            data-testid="breakout-rooms-loading-row"
            className="border-b border-chatroom-border"
          >
            <div className="flex items-stretch">
              <div
                data-testid="breakout-rooms-loading-box"
                aria-hidden="true"
                className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 py-2"
              >
                <Skeleton
                  data-part="dot"
                  className={`${BREAKOUT_STATUS_DOT_BASE} ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <Skeleton
                    data-part="name"
                    className={`h-2.5 ${row.name} ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                  />
                  <Skeleton
                    data-part="meta"
                    className={`h-2 ${row.meta} ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                  />
                </span>
                <Skeleton
                  data-part="status"
                  className={`h-2 shrink-0 ${row.status} ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                />
                <Skeleton
                  data-part="chevron"
                  className={`h-3.5 w-2 shrink-0 ${BREAKOUT_SKELETON_BLOCK} ${delay}`}
                />
              </div>
              {/* Action gutter: the loaded row reserves a 32px kebab column (`h-8 w-8` + `pr-2`).
                  Reserve the same width so the chevron lines up, and leave it empty — a filled
                  block would promise an action the loading state cannot know about. */}
              <span aria-hidden="true" className="mr-2 w-8 shrink-0" />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
