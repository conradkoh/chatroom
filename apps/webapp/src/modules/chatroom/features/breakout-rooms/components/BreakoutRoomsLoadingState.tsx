'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

import { Skeleton } from '@/components/ui/skeleton';

/** Initial list load: three row-shaped skeletons. */
export function BreakoutRoomsLoadingState() {
  return (
    <ul
      data-testid="breakout-rooms-loading"
      aria-busy="true"
      aria-label="Loading breakout rooms"
      className="border-t-2 border-chatroom-border"
    >
      {[0, 1, 2].map((index) => (
        <li key={index}>
          <Skeleton className="h-14 w-full rounded-none" />
        </li>
      ))}
    </ul>
  );
}
