import { groupChatroomsByRecency, type RecencyBucket } from './groupChatroomsByRecency';
import type { ChatroomStatus } from '../../../domain/entities/chatroom-status';
import type { ChatroomWithStatus } from '../context/ChatroomListingContext';
import { isChatroomCompleted } from '../viewModels/chatroomViewModel';

export const RECENCY_SECTIONS: readonly { key: RecencyBucket; label: string }[] = [
  { key: 'lastDay', label: 'Last Day' },
  { key: 'lastWeek', label: 'Last Week' },
  { key: 'lastMonth', label: 'Last Month' },
  { key: 'older', label: 'Older' },
] as const;

export interface PartitionedChatroomListing {
  active: ChatroomWithStatus[];
  recentByRecency: Record<RecencyBucket, ChatroomWithStatus[]>;
  completed: ChatroomWithStatus[];
}

const EMPTY_PARENT_IDS: ReadonlySet<string> = new Set();

/** The Active predicate for a projected chatroom state. Ephemeral children use it too. */
export function isChatroomActiveState(state: ChatroomStatus['state'] | undefined): boolean {
  return state === 'active' || state === 'attention';
}

/**
 * Splits the main listing into Active, recency, and Completed sections.
 * `activeEphemeralParentIds` holds main chatroom ids that have a non-archived
 * ephemeral child in a state that matches `isChatroomActiveState`. Such a
 * parent joins Active even when its own state is offline.
 */
export function partitionChatroomListing(
  chatrooms: ChatroomWithStatus[],
  statuses: ReadonlyMap<string, ChatroomStatus>,
  activeEphemeralParentIds: ReadonlySet<string> = EMPTY_PARENT_IDS
): PartitionedChatroomListing {
  const completed = chatrooms.filter((c) => isChatroomCompleted(c, statuses.get(c._id)?.state));
  const completedIds = new Set(completed.map((c) => c._id));

  const active = chatrooms
    .filter(
      (c) =>
        !completedIds.has(c._id) &&
        (isChatroomActiveState(statuses.get(c._id)?.state) || activeEphemeralParentIds.has(c._id))
    )
    .sort((a, b) => a._creationTime - b._creationTime);

  const activeIds = new Set(active.map((c) => c._id));
  const remaining = chatrooms.filter((c) => !activeIds.has(c._id) && !completedIds.has(c._id));

  return {
    active,
    recentByRecency: groupChatroomsByRecency(remaining),
    completed,
  };
}

/** Flatten partitioned listing in sidebar display order (for table view). */
export function flattenPartitionedCurrent(
  partitioned: PartitionedChatroomListing
): ChatroomWithStatus[] {
  return [
    ...partitioned.active,
    ...RECENCY_SECTIONS.flatMap(({ key }) => partitioned.recentByRecency[key]),
  ];
}
