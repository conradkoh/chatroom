'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useRouter } from 'next/navigation';
import type { RefObject } from 'react';

import { ErrorBoundary } from '../ErrorBoundary';
import { EphemeralChildRow } from './EphemeralChildRow';
import { EPHEMERAL_GROUP_LABEL } from './ephemeralCopy';

interface EphemeralChildrenProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The element that receives focus after a confirmed child delete. */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
}

function ChildrenList({ parentChatroomId, finalFocus }: EphemeralChildrenProps) {
  const router = useRouter();
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, { parentChatroomId });

  // No stale list, no empty placeholder and no row-level error.
  if (!children || children.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={EPHEMERAL_GROUP_LABEL}
      data-testid="ephemeral-children"
      className="ml-4 border-l border-chatroom-border"
    >
      {children.map((child) => (
        <EphemeralChildRow
          key={child.chatroomId}
          child={child}
          onOpen={() => router.push(`/app/chatroom?id=${child.chatroomId}`)}
          finalFocus={finalFocus}
        />
      ))}
    </div>
  );
}

/** A failed children read stays invisible in the sidebar; the subscription reconnects on its own. */
export function EphemeralChildren({ parentChatroomId, finalFocus }: EphemeralChildrenProps) {
  return (
    <ErrorBoundary fallback={null}>
      <ChildrenList parentChatroomId={parentChatroomId} finalFocus={finalFocus} />
    </ErrorBoundary>
  );
}
