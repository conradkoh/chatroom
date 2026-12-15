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
  /** The open chatroom ID, used to highlight the matching child row. */
  activeChatroomId?: string | undefined;
  /** The element that receives focus after a confirmed child archive or accepted cleanup retry. */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
}

function ChildrenList({ parentChatroomId, activeChatroomId, finalFocus }: EphemeralChildrenProps) {
  const router = useRouter();
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, { parentChatroomId });

  // No stale list, no empty placeholder and no row-level error.
  if (!children || children.length === 0) return null;
  const { rows, cleanupRecovery } = splitEphemeralListing(children);
  if (rows.length === 0 && cleanupRecovery.length === 0) return null;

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
        onOpen={(chatroomId) => router.push(`/app/chatroom?id=${chatroomId}`)}
        finalFocus={finalFocus}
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
  activeChatroomId,
  finalFocus,
}: EphemeralChildrenProps) {
  return (
    <ErrorBoundary fallback={null}>
      <ChildrenList
        parentChatroomId={parentChatroomId}
        activeChatroomId={activeChatroomId}
        finalFocus={finalFocus}
      />
    </ErrorBoundary>
  );
}
