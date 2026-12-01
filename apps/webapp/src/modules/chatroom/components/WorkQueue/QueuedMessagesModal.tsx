'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { Plus } from 'lucide-react';
import React, { useCallback, useState } from 'react';

import { ReorderableQueuedList } from './ReorderableQueuedList';
import { useEnqueueMessageAtFront } from '../../hooks/useQueuedMessageActions';
import type { Message } from '../../types/message';
import { QueueFrontMessageModal } from '../QueueFrontMessageModal';

import { Button } from '@/components/ui/button';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
} from '@/components/ui/fixed-modal';

export interface QueuedMessagesModalProps {
  chatroomId: Id<'chatroom_rooms'>;
  messages: Message[];
  /** false while listQueued is loading. Defaults to true so the indicator needs no change. */
  enabled?: boolean;
  onClose: () => void;
  onDelete: (queuedMessageId: string) => Promise<void>;
}

/** Full list of queued messages — supports reorder, edit/delete, and add-to-front. */
export function QueuedMessagesModal({
  chatroomId,
  messages,
  enabled = true,
  onClose,
  onDelete,
}: QueuedMessagesModalProps) {
  const [isAddToFrontOpen, setIsAddToFrontOpen] = useState(false);
  const addToFront = useEnqueueMessageAtFront(chatroomId);
  const closeAddToFront = useCallback(() => setIsAddToFrontOpen(false), []);

  return (
    <>
      <FixedModal isOpen onClose={onClose} maxWidth="max-w-xl" className="sm:max-h-[70vh]">
        <FixedModalContent>
          <FixedModalHeader onClose={onClose} className="py-4">
            <span className="min-w-0 truncate text-sm font-bold uppercase tracking-wide text-chatroom-text-primary">
              Queued Messages ({messages.length})
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="ml-auto shrink-0 pointer-coarse:size-9"
              onClick={() => setIsAddToFrontOpen(true)}
              aria-label="Add message to front of queue"
              title="Add message to front of queue"
              data-testid="queued-modal-front-add-button"
            >
              <Plus />
            </Button>
          </FixedModalHeader>

          <FixedModalBody className="p-0">
            {messages.length === 0 ? (
              <div className="p-8 text-center text-chatroom-text-muted text-sm">
                No queued messages
              </div>
            ) : (
              <ReorderableQueuedList
                chatroomId={chatroomId}
                messages={messages}
                enabled={enabled}
                onDelete={onDelete}
                feedbackStickyTop
              />
            )}
          </FixedModalBody>
        </FixedModalContent>
      </FixedModal>

      <QueueFrontMessageModal
        isOpen={isAddToFrontOpen}
        onClose={closeAddToFront}
        onSubmit={addToFront}
      />
    </>
  );
}
