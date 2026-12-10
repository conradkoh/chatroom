'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useRouter } from 'next/navigation';

import { ErrorBoundary } from '../ErrorBoundary';
import { EphemeralChildRow } from './EphemeralChildRow';
import { EPHEMERAL_GROUP_LABEL } from './ephemeralCopy';

interface EphemeralChildrenProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** Called after a confirmed child delete settles, so focus can return to the parent row. */
  onChildDeleteSettled?: (() => void) | undefined;
}

function ChildrenList({ parentChatroomId, onChildDeleteSettled }: EphemeralChildrenProps) {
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
          onDeleteSettled={onChildDeleteSettled}
        />
      ))}
    </div>
  );
}

/** A failed children read stays invisible in the sidebar; the subscription reconnects on its own. */
export function EphemeralChildren({
  parentChatroomId,
  onChildDeleteSettled,
}: EphemeralChildrenProps) {
  return (
    <ErrorBoundary fallback={null}>
      <ChildrenList
        parentChatroomId={parentChatroomId}
        onChildDeleteSettled={onChildDeleteSettled}
      />
    </ErrorBoundary>
  );
}
