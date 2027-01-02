'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useMemo, type RefObject } from 'react';

import { EphemeralChildRow, type EphemeralChildRowDensity } from './EphemeralChildRow';
import { orderEphemeralChildren, splitEphemeralListing } from './ephemeralRowState';
import type { EphemeralChild } from './types';
import { useChatroomStatusMap } from '../../hooks/useChatroomStatus';

/**
 * The one child list for both surfaces. It owns the ordering and the per-child
 * status read, so the sidebar group and the mobile sheet cannot diverge.
 */
export function EphemeralChildList({
  children,
  density,
  activeChatroomId,
  onOpen,
  finalFocus,
  parentDisplayName,
}: {
  children: readonly EphemeralChild[];
  density: EphemeralChildRowDensity;
  /** The open chatroom ID, used to highlight the matching nested row. */
  activeChatroomId?: string | undefined;
  onOpen: (chatroomId: Id<'chatroom_rooms'>) => void;
  finalFocus?: RefObject<HTMLElement | null> | undefined;
  /** Parent row display name, passed to every row. */
  parentDisplayName?: string | undefined;
}) {
  const ordered = useMemo(
    () => orderEphemeralChildren(splitEphemeralListing(children).rows),
    [children]
  );
  const chatroomIds = useMemo(() => ordered.map((child) => child.chatroomId), [ordered]);
  const { statuses } = useChatroomStatusMap(chatroomIds);

  return (
    <>
      {ordered.map((child) => (
        <EphemeralChildRow
          key={child.chatroomId}
          child={child}
          status={statuses.get(child.chatroomId)}
          density={density}
          activeChatroomId={activeChatroomId}
          onOpen={() => onOpen(child.chatroomId)}
          finalFocus={finalFocus}
          parentDisplayName={parentDisplayName}
        />
      ))}
    </>
  );
}
