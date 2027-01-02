'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { RefObject } from 'react';

import { useChatroomListing } from '../../context/ChatroomListingContext';
import { EphemeralChildList } from '../ephemeral/EphemeralChildList';
import { EphemeralCleanupRecovery } from '../ephemeral/EphemeralCleanupRecovery';
import { EPHEMERAL_GROUP_LABEL } from '../ephemeral/ephemeralCopy';
import { splitEphemeralListing } from '../ephemeral/ephemeralRowState';

import { cn } from '@/lib/utils';

export type ListingEphemeralSurface = 'card' | 'table';

/**
 * The sidebar group (`EphemeralChildren`) uses the same box, so the child list
 * reads as nested under its parent on every surface.
 */
const NESTED_GUIDE_CLASS = 'ml-4 border-l border-chatroom-border';

/**
 * The divider the group draws against its parent surface. The guide supplies
 * the border color, so a surface entry sets the width only.
 *
 * The table entry adds a desktop inset so the child name starts at the parent
 * Name column: 37px inset + 1px guide + 12px row px-3 + 6px dot + 8px gap-2 =
 * 64px, which equals the parent row's 16px px-4 + 32px star column + 16px gap-4.
 */
const SURFACE_CLASS: Record<ListingEphemeralSurface, string> = {
  card: 'border-t',
  table: 'border-b last:border-b-0 lg:ml-[37px]',
};

export interface ListingEphemeralChildrenProps {
  parentChatroomId: string;
  /** Parent card or row display name. */
  parentDisplayName: string;
  /** Same navigation callback the parent card uses. */
  onOpen: (chatroomId: Id<'chatroom_rooms'>) => void;
  /** The parent card element. Focus returns here after a confirmed child completion. */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
  surface: ListingEphemeralSurface;
}

/**
 * One parent's ephemeral children in the `/app` listing. The group renders
 * nothing while the owned-child read is loading, when it fails, and when the
 * parent has no visible children or failed cleanup recovery, so the parent cell
 * is just the card.
 */
export function ListingEphemeralChildren({
  parentChatroomId,
  parentDisplayName,
  onOpen,
  finalFocus,
  surface,
}: ListingEphemeralChildrenProps) {
  const { ephemeralChildrenByParentId } = useChatroomListing();
  const children = ephemeralChildrenByParentId.get(parentChatroomId) ?? [];
  const { rows, cleanupRecovery } = splitEphemeralListing(children);
  if (rows.length === 0 && cleanupRecovery.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={EPHEMERAL_GROUP_LABEL}
      data-testid="listing-ephemeral-children"
      data-parent-chatroom-id={parentChatroomId}
      data-surface={surface}
      className={cn(NESTED_GUIDE_CLASS, SURFACE_CLASS[surface])}
    >
      <div className="flex flex-col divide-y divide-chatroom-border">
        <EphemeralChildList
          children={children}
          density="listing"
          onOpen={onOpen}
          finalFocus={finalFocus}
          parentDisplayName={parentDisplayName}
        />
        <EphemeralCleanupRecovery
          items={cleanupRecovery}
          density="listing"
          fallbackFocus={finalFocus}
        />
      </div>
    </div>
  );
}
