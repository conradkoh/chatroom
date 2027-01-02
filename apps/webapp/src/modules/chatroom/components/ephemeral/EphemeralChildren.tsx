'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useRouter } from 'next/navigation';
import type { RefObject } from 'react';

import { ErrorBoundary } from '../ErrorBoundary';
import { EphemeralChildList } from './EphemeralChildList';
import { EphemeralCleanupRecovery } from './EphemeralCleanupRecovery';
import { EPHEMERAL_GROUP_LABEL } from './ephemeralCopy';
import { splitEphemeralListing } from './ephemeralRowState';

interface EphemeralChildrenProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** Parent row display name; undefined when the parent row is missing. */
  parentDisplayName?: string | undefined;
  /** The open chatroom ID, used to highlight the matching child row. */
  activeChatroomId?: string | undefined;
  /** Replaces the default route push so a parent surface can react to the click. */
  onSelect?: ((chatroomId: string) => void) | undefined;
  /** The element that receives focus after a confirmed child completion or accepted cleanup retry. */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
}

// fallow-ignore-next-line complexity
function ChildrenList({
  parentChatroomId,
  parentDisplayName,
  activeChatroomId,
  onSelect,
  finalFocus,
}: EphemeralChildrenProps) {
  const router = useRouter();
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, { parentChatroomId });

  // No stale list, no empty placeholder and no row-level error.
  if (!children || children.length === 0) return null;
  const { rows, cleanupRecovery } = splitEphemeralListing(children);
  if (rows.length === 0 && cleanupRecovery.length === 0) return null;
  const openChild =
    onSelect ?? ((chatroomId: string) => router.push(`/app/chatroom?id=${chatroomId}`));

  return (
    <div
      role="group"
      aria-label={EPHEMERAL_GROUP_LABEL}
      data-testid="ephemeral-children"
      className="ml-4 border-l border-chatroom-border"
    >
      <EphemeralChildList
        children={children}
        density="nested"
        activeChatroomId={activeChatroomId}
        onOpen={openChild}
        finalFocus={finalFocus}
        parentDisplayName={parentDisplayName}
      />
      <EphemeralCleanupRecovery
        items={cleanupRecovery}
        density="nested"
        fallbackFocus={finalFocus}
      />
    </div>
  );
}

/** A failed children read stays invisible in the sidebar; the subscription reconnects on its own. */
export function EphemeralChildren({
  parentChatroomId,
  parentDisplayName,
  activeChatroomId,
  onSelect,
  finalFocus,
}: EphemeralChildrenProps) {
  return (
    <ErrorBoundary fallback={null}>
      <ChildrenList
        parentChatroomId={parentChatroomId}
        parentDisplayName={parentDisplayName}
        activeChatroomId={activeChatroomId}
        onSelect={onSelect}
        finalFocus={finalFocus}
      />
    </ErrorBoundary>
  );
}
