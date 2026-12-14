'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { RefObject } from 'react';

import { useChatroomListing } from '../../context/ChatroomListingContext';
import { EphemeralChildList } from '../ephemeral/EphemeralChildList';
import { EPHEMERAL_GROUP_LABEL } from '../ephemeral/ephemeralCopy';

export interface ListingEphemeralChildrenProps {
  parentChatroomId: string;
  /** Same navigation callback the parent card uses. */
  onOpen: (chatroomId: Id<'chatroom_rooms'>) => void;
  /** The parent card element. Focus returns here after a confirmed child archive. */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
}

/**
 * One parent's ephemeral children in the `/app` listing. The group renders
 * nothing while the owned-child read is loading, when it fails, and when the
 * parent has no children, so the parent cell is just the card.
 */
export function ListingEphemeralChildren({
  parentChatroomId,
  onOpen,
  finalFocus,
}: ListingEphemeralChildrenProps) {
  const { ephemeralChildrenByParentId } = useChatroomListing();
  const children = ephemeralChildrenByParentId.get(parentChatroomId) ?? [];
  if (children.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={EPHEMERAL_GROUP_LABEL}
      data-testid="listing-ephemeral-children"
      data-parent-chatroom-id={parentChatroomId}
      // `lg:hidden` is the first-paint guard: the desktop gate unmounts this
      // subtree one effect later, and the class keeps the first frame stable.
      className="mt-1 ml-4 border-l border-chatroom-border lg:hidden"
    >
      <EphemeralChildList
        children={children}
        density="panel"
        onOpen={onOpen}
        finalFocus={finalFocus}
      />
    </div>
  );
}
