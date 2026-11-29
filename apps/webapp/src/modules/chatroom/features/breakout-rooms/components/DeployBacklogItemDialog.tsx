'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useMemo, useState } from 'react';

import { CreateBreakoutRoomDialog } from './CreateBreakoutRoomDialog';
import { useChatroomTeam } from '../../../hooks/useChatroomTeam';
import { useOverlayDismissStack } from '../../../hooks/useOverlayDismissStack';
import { useBreakoutAvailability } from '../hooks/useBreakoutRooms';
import { breakoutSeedFromItem } from '../lib/backlogSeed';

export interface DeployBacklogItemDialogProps {
  onOpenChange: (open: boolean) => void;
  /** The parent backlog item; `chatroomId` is the parent (the backlog owner). */
  item: { _id: Id<'chatroom_backlog'>; chatroomId: Id<'chatroom_rooms'>; content: string };
  onDeployed: (chatroomId: string) => void;
}

/**
 * The deploy layer for one backlog item: the shared create dialog seeded from the item.
 *
 * Mounted only while the deploy is open (the host renders it under `deployOpen`), so the
 * availability and team subscriptions exist only for that span. The mounted component is the
 * open deploy layer: it owns the overlay dismiss entry, so Escape closes this dialog and leaves
 * the detail modal open.
 */
export function DeployBacklogItemDialog({
  item,
  onOpenChange,
  onDeployed,
}: DeployBacklogItemDialogProps) {
  const availability = useBreakoutAvailability(item.chatroomId);
  const parentTeam = useChatroomTeam(item.chatroomId);
  const [submitting, setSubmitting] = useState(false);
  const { _id, content } = item;
  const seed = useMemo(() => breakoutSeedFromItem({ _id, content }), [_id, content]);

  // The base-ui dialog does not register with the overlay stack, so this layer must. While the
  // create is in flight, Escape does nothing: the mutation may already be writing the room.
  useOverlayDismissStack(true, () => {
    if (!submitting) onOpenChange(false);
  });

  return (
    <CreateBreakoutRoomDialog
      open
      onOpenChange={onOpenChange}
      parentChatroomId={item.chatroomId}
      availability={availability}
      parentTeamId={parentTeam.teamId}
      parentTeamName={parentTeam.teamName ?? ''}
      seed={seed}
      onSubmittingChange={setSubmitting}
      onCreated={onDeployed}
    />
  );
}
