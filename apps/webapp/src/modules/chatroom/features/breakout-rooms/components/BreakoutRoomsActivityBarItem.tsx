'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { GitFork } from 'lucide-react';

import { ActivityBarItem } from '../../../components/ActivityBarItem';
import { useBreakoutAttentionCount, useBreakoutAvailability } from '../hooks/useBreakoutRooms';
import { dockerShortReason } from '../lib/breakoutCopy';

interface BreakoutRoomsActivityBarItemProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  isActive: boolean;
  onClick: () => void;
}

/**
 * The breakout rooms entry in the activity bar. Owns the two always-mounted breakout
 * subscriptions (attention count and availability); the list stays unmounted until the
 * view opens. Never hidden when Docker is not ready — the indicator only warns.
 */
export function BreakoutRoomsActivityBarItem({
  parentChatroomId,
  isActive,
  onClick,
}: BreakoutRoomsActivityBarItemProps) {
  const count = useBreakoutAttentionCount(parentChatroomId);
  const availability = useBreakoutAvailability(parentChatroomId);

  const dockerState = availability?.dockerState;
  const dockerReason =
    dockerState !== undefined && dockerState !== 'ready' ? dockerShortReason(dockerState) : null;

  const parts: string[] = ['Breakout Rooms'];
  if (count !== undefined && count > 0) parts.push(`${count} need you`);
  if (dockerReason) parts.push(`Docker not ready: ${dockerReason}`);
  const label = parts.join(', ');

  return (
    <ActivityBarItem
      icon={<GitFork size={20} />}
      label={label}
      isActive={isActive}
      onClick={onClick}
      badge={
        count !== undefined && count > 0
          ? { count, ariaLabel: `Breakout Rooms, ${count} need you` }
          : undefined
      }
      indicator={
        dockerReason
          ? { tone: 'error', ariaLabel: `Breakout Rooms, Docker not ready: ${dockerReason}` }
          : null
      }
    />
  );
}
