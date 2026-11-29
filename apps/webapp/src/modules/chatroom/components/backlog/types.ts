import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import type { BacklogItemStatus } from '../../../../domain/entities/backlog-item';

/** The breakout room that holds a deploy claim on a backlog item, resolved for display. */
export interface BacklogItemBreakoutClaim {
  chatroomId: Id<'chatroom_rooms'>;
  /** The claiming room's display name, exactly as stored. */
  roomName: string;
}

/**
 * Represents an item from the dedicated chatroom_backlog table.
 * This is the canonical shared interface for all backlog UI components.
 */
export interface BacklogItem {
  _id: Id<'chatroom_backlog'>;
  chatroomId: Id<'chatroom_rooms'>;
  createdBy: string;
  content: string;
  status: BacklogItemStatus;
  assignedTo?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  complexity?: 'low' | 'medium' | 'high';
  value?: 'low' | 'medium' | 'high';
  priority?: number;
  legacyTaskId?: Id<'chatroom_tasks'>;
  /** Breakout deploy claim. Read-only in the UI: no un-claim action, no navigation. */
  breakoutClaim?: BacklogItemBreakoutClaim;
}
