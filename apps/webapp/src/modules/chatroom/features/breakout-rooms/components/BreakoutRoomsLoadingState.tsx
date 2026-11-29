'use client';

import { BREAKOUT_ROW_BOX_CLASS, BREAKOUT_ROW_DIVIDER_CLASS } from '../lib/breakoutRowClasses';
import {
  BREAKOUT_SKELETON_BLOCK,
  BREAKOUT_SKELETON_ROW_DELAY,
} from '../lib/breakoutSkeletonClasses';
import { BREAKOUT_STATUS_DOT_BASE } from '../lib/breakoutStatusDisplay';

import { Skeleton } from '@/components/ui/skeleton';

/**
 * Placeholder widths and pulse step, one entry per row. Loaded names and meta lines vary in length,
 * so three identical bars read as a table; these read as three rooms without claiming any data.
 */
const LOADING_ROWS = [
  {
    name: 'w-2/5 max-w-36',
    meta: 'w-3/5 max-w-52',
    status: 'w-14',
    delay: BREAKOUT_SKELETON_ROW_DELAY[0],
  },
  {
    name: 'w-1/2 max-w-44',
    meta: 'w-1/2 max-w-40',
    status: 'w-16',
    delay: BREAKOUT_SKELETON_ROW_DELAY[1],
  },
  {
    name: 'w-1/3 max-w-28',
    meta: 'w-2/3 max-w-56',
    status: 'w-12',
    delay: BREAKOUT_SKELETON_ROW_DELAY[2],
  },
] as const;

/**
 * Initial list load: three placeholder rows that mirror `BreakoutRoomListItem`. The row box and its
 * 1px divider come from `breakoutRowClasses`, so the rows measure the same 49px as the loaded list
 * and nothing moves when the query answers. The status region is a `div` because `role="status"` is
 * not a permitted role on a list, and the list inside it is decorative — every child is hidden and
 * nothing is focusable. No props: the count is unknown by definition.
 */
export function BreakoutRoomsLoadingState() {
  return (
    <div
      data-testid="breakout-rooms-loading"
      role="status"
      aria-busy="true"
      aria-label="Loading breakout rooms"
      className="border-t-2 border-chatroom-border"
    >
      <ul aria-hidden="true">
        {LOADING_ROWS.map((row, index) => (
          <li
            key={index}
            data-testid="breakout-rooms-loading-row"
            className={BREAKOUT_ROW_DIVIDER_CLASS}
          >
            <div className="flex items-stretch">
              <div
                data-testid="breakout-rooms-loading-box"
                aria-hidden="true"
                className={BREAKOUT_ROW_BOX_CLASS}
              >
                <Skeleton
                  data-part="dot"
                  className={`${BREAKOUT_STATUS_DOT_BASE} ${BREAKOUT_SKELETON_BLOCK} ${row.delay}`}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <Skeleton
                    data-part="name"
                    className={`h-2.5 ${row.name} ${BREAKOUT_SKELETON_BLOCK} ${row.delay}`}
                  />
                  <Skeleton
                    data-part="meta"
                    className={`h-2 ${row.meta} ${BREAKOUT_SKELETON_BLOCK} ${row.delay}`}
                  />
                </span>
                <Skeleton
                  data-part="status"
                  className={`h-2 shrink-0 ${row.status} ${BREAKOUT_SKELETON_BLOCK} ${row.delay}`}
                />
                <Skeleton
                  data-part="chevron"
                  className={`h-3.5 w-2 shrink-0 ${BREAKOUT_SKELETON_BLOCK} ${row.delay}`}
                />
              </div>
              {/* Action gutter: the loaded row reserves a 32px kebab column (`h-8 w-8` + `pr-2`).
                  Reserve the same width so the chevron lines up, and leave it empty — a filled
                  block would promise an action the loading state cannot know about.
                  Known limit, horizontal only: a stopped or failed row also renders `Restart room`
                  (~110-120px) in that column, so the text column narrows when such a row resolves.
                  Row height stays 49px either way; only the width of the text column changes. */}
              <span aria-hidden="true" className="mr-2 w-8 shrink-0" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
