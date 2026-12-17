'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { Timer } from 'lucide-react';
import React, { memo, useState } from 'react';

import { useQueuedMessageActions } from '../hooks/useQueuedMessageActions';
import type { Message } from '../types/message';
import { QueuedMessageDetailModal } from './WorkQueue/QueuedMessageDetailModal';
import { QueuedMessagesModal } from './WorkQueue/QueuedMessagesModal';

// ─── Props ────────────────────────────────────────────────────────────────────

interface QueuedMessagesIndicatorProps {
  chatroomId: Id<'chatroom_rooms'>;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * Lightweight single-line indicator shown directly above the chat input when
 * there are queued messages waiting to be sent.
 *
 * Design:
 * - ~24-28 px tall — a thin strip, not a full card.
 * - Minimum 36 px touch target on mobile (`min-h-9`).
 * - Shows the OLDEST (front-of-queue) message truncated to one line.
 *   `api.messages.listQueued` returns ascending by `queuePosition`, so index 0
 *   is the front of the queue — the message the backend promotes next.
 * - Shows `(+N more)` badge when more than one message is queued.
 * - Clicking opens the detail modal when exactly 1 message is queued, or the
 *   list modal when 2+ messages are queued.
 * - Returns `null` when there are zero queued messages — no visual at all.
 */
export const QueuedMessagesIndicator = memo(function QueuedMessagesIndicator({
  chatroomId,
}: QueuedMessagesIndicatorProps) {
  const queuedMessagesRaw = useSessionQuery(api.messages.listQueued, {
    chatroomId,
  });
  const queuedMessages = (queuedMessagesRaw ?? []) as Message[];

  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [isListModalOpen, setIsListModalOpen] = useState(false);

  const { deleteQueuedMessage: handleDelete } = useQueuedMessageActions();

  // Return null when there are no queued messages — no indicator shown.
  if (queuedMessages.length === 0) return null;

  // listQueued returns ascending order (oldest first) — index 0 is the front of
  // the queue, matching the message the backend promotes next.
  const frontMessage = queuedMessages[0];
  if (!frontMessage) return null;
  const extraCount = queuedMessages.length - 1;

  const handleOpen = () => {
    if (queuedMessages.length > 1) {
      setIsListModalOpen(true);
    } else {
      setIsDetailModalOpen(true);
    }
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        aria-label={`${queuedMessages.length} queued message${queuedMessages.length > 1 ? 's' : ''} — click to view`}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        }}
        className="flex items-center gap-2 min-h-9 px-3 py-1.5 bg-chatroom-status-slow/5 border-b border-chatroom-status-slow/15 cursor-pointer hover:bg-chatroom-status-slow/10 transition-colors"
      >
        {/* Icon */}
        <Timer size={12} className="text-chatroom-status-slow flex-shrink-0" />

        {/* Label */}
        <span className="text-[10px] font-bold uppercase tracking-wide text-chatroom-status-slow flex-shrink-0">
          Queued
        </span>

        {/* Front-of-queue message content — truncated to 1 line */}
        <span className="text-xs text-chatroom-text-muted line-clamp-1 min-w-0 flex-1">
          {frontMessage.content}
        </span>

        {/* "+N more" badge */}
        {extraCount > 0 && (
          <span className="text-[10px] text-chatroom-status-slow flex-shrink-0 tabular-nums">
            (+{extraCount} more)
          </span>
        )}
      </div>

      {isListModalOpen && (
        <QueuedMessagesModal
          chatroomId={chatroomId}
          messages={queuedMessages}
          onClose={() => setIsListModalOpen(false)}
          onDelete={handleDelete}
        />
      )}

      {/* Detail modal for the front-of-queue message (single-message tap) */}
      <QueuedMessageDetailModal
        chatroomId={chatroomId}
        message={frontMessage}
        isOpen={isDetailModalOpen}
        onClose={() => setIsDetailModalOpen(false)}
        onDelete={handleDelete}
      />
    </>
  );
});
