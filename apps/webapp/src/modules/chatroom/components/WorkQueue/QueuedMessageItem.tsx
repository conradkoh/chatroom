'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { Check, ChevronDown, ChevronUp, GripVertical, Loader2, X } from 'lucide-react';
import React, { memo, useCallback, useEffect, useState } from 'react';

import { QueuedMessageDetailModal } from './QueuedMessageDetailModal';
import { WorkQueuePreviewText } from './WorkQueuePreviewText';
import { MessageAttachmentChips } from '../../attachments';
import type { QueuedItemReorderProps, QueuedRowState } from '../../hooks/useQueuedMessageReorder';
import type { Message } from '../../types/message';
import { QueuedMessageEnvelopeControls } from '../QueuedMessageEnvelopeControls';
import { WorkQueueDeleteButton } from '../shared/WorkQueueDeleteButton';
import { WorkQueueRow } from '../shared/WorkQueueRow';

import { Button } from '@/components/ui/button';
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer';
import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Returns a human-readable elapsed time string that updates every second. */
function useElapsedTime(creationTime: number): string {
  const [elapsed, setElapsed] = useState(() => formatElapsed(creationTime));

  useEffect(() => {
    const update = () => setElapsed(formatElapsed(creationTime));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [creationTime]);

  return elapsed;
}

function formatElapsed(creationTime: number): string {
  const diffMs = Date.now() - creationTime;
  const totalSecs = Math.floor(diffMs / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  const remainMins = mins % 60;
  return `${hrs}h ${remainMins}m`;
}

function hasAttachments(message: Message): boolean {
  const attachedGroups = [
    message.attachedTasks,
    message.attachedBacklogItems,
    message.attachedMessages,
    message.attachedSnippets,
  ];
  return attachedGroups.some((group) => (group?.length ?? 0) > 0);
}

/** Attachment chips strip, or nothing when the message carries no attachments. */
function attachmentsFor(message: Message): React.ReactNode {
  return hasAttachments(message) ? <MessageAttachmentChips message={message} /> : undefined;
}

const ROW_STATE_CLASS: Record<QueuedRowState, string | undefined> = {
  idle: undefined,
  dragging: 'opacity-50',
  lifted: 'bg-chatroom-accent/10 ring-1 ring-inset ring-chatroom-accent',
  saving: 'bg-chatroom-accent/5',
  locked: undefined,
};

const DROP_EDGE_CLASS = {
  before: 'before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-chatroom-accent',
  after: 'before:absolute before:inset-x-0 before:bottom-0 before:h-0.5 before:bg-chatroom-accent',
} as const;

/** Row chrome for each reorder phase and for the drag drop line. */
function rowStateClassName(
  state: QueuedRowState | undefined,
  dropEdge: 'before' | 'after' | null | undefined
): string {
  return cn(state && ROW_STATE_CLASS[state], dropEdge && DROP_EDGE_CLASS[dropEdge]);
}

/** Drag-and-drop attributes on the row root; absent when reorder is unavailable. */
function rowRootProps(message: Message, reorder: QueuedItemReorderProps | undefined) {
  if (!reorder) return undefined;
  return {
    'data-queued-id': message._id,
    'data-testid': `queued-row-${message._id}`,
    onDragOver: reorder.onRowDragOver,
    onDragLeave: reorder.onRowDragLeave,
    onDrop: reorder.onRowDrop,
  };
}

/** Elapsed time, with a NEXT marker on the row `promoteNextTask` will take first. */
function metaFor(elapsed: string, reorder: QueuedItemReorderProps | undefined): React.ReactNode {
  if (reorder?.isNext !== true) return elapsed;
  return (
    <>
      {elapsed} ·{' '}
      <span className="font-bold uppercase tracking-wide text-chatroom-accent">Next</span>
    </>
  );
}

// ─── Reorder controls ────────────────────────────────────────────────────────

/**
 * Handle copy for each pointer kind. A finger never starts a native HTML5 drag,
 * so the touch copy leads with "Hold and drag": press and hold the grip until
 * the row lifts, then drag. Tapping still picks the row up for Up, Down and Done,
 * and that path is named too because a finger cannot hover to discover a gesture.
 */
function reorderHandleTitle(isCoarsePointer: boolean): string {
  if (isCoarsePointer) {
    return 'Hold and drag to reorder, or tap to pick up and use Up, Down and Done';
  }
  return 'Drag to reorder, or press Space to pick up';
}

/**
 * Drag handle: a `<span role="button">` because Firefox will not drag a `<button>`.
 *
 * `touch-none` hands the whole pointer stream to the handlers. With
 * `touch-manipulation` the browser starts panning the list on the first move and
 * cancels the press with `pointercancel`, which makes a hold-to-drag impossible.
 * The cost is that a list scroll cannot start on this 36 px grip; it can start
 * anywhere else in the row.
 *
 * `select-none` and `[-webkit-touch-callout:none]` stop the selection because the
 * hold timer and the browser's own selection gesture run at the same time. They
 * are not gated on the pointer kind: a mouse press on a lifted grip selects too.
 */
function ReorderHandle({
  messageId,
  reorder,
}: {
  messageId: string;
  reorder: QueuedItemReorderProps;
}) {
  const state = reorder.state;
  const isCoarsePointer = useIsCoarsePointer();
  // `draggable` serves a mouse, a trackpad and a pen: those still start a native
  // HTML5 drag. It is not gated on the pointer kind, because `(pointer: coarse)`
  // says the primary pointer is a finger, not that the user has no mouse:
  // tablets with a trackpad and touchscreen laptops still drag. Gating it took
  // drag-to-reorder away from those users (PR #1880). A finger never starts a
  // native drag, so touch runs through the pointer press-and-hold path in
  // `useQueuedMessageReorder` instead.
  const isDraggable = state === 'idle';
  return (
    <span
      role="button"
      tabIndex={state === 'locked' ? -1 : 0}
      draggable={isDraggable}
      ref={reorder.registerHandle}
      aria-label={`Reorder: position ${reorder.index + 1} of ${reorder.total}`}
      aria-pressed={state === 'lifted'}
      aria-disabled={state === 'locked' || undefined}
      title={reorderHandleTitle(isCoarsePointer)}
      data-testid={`queued-reorder-handle-${messageId}`}
      onDragStart={reorder.onHandleDragStart}
      onDragEnd={reorder.onHandleDragEnd}
      onPointerDown={reorder.onHandlePointerDown}
      onPointerMove={reorder.onHandlePointerMove}
      onPointerUp={reorder.onHandlePointerUp}
      onPointerCancel={reorder.onHandlePointerCancel}
      onClick={reorder.onHandleActivate}
      onKeyDown={reorder.onHandleKeyDown}
      className="flex h-9 w-7 touch-none select-none [-webkit-touch-callout:none] items-center justify-center text-chatroom-text-muted opacity-60 cursor-grab hover:bg-chatroom-bg-hover hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-chatroom-accent active:cursor-grabbing aria-pressed:bg-chatroom-accent/10 aria-pressed:text-chatroom-accent aria-pressed:opacity-100 aria-disabled:cursor-default aria-disabled:opacity-30 pointer-coarse:size-9 pointer-coarse:border pointer-coarse:border-chatroom-border-strong pointer-coarse:bg-chatroom-bg-tertiary pointer-coarse:text-chatroom-text-primary pointer-coarse:opacity-100"
    >
      <GripVertical size={14} aria-hidden />
    </span>
  );
}

/** While the write is in flight the handle is swapped for a spinner. */
function handleSlot(messageId: string, reorder: QueuedItemReorderProps | undefined) {
  if (!reorder) return undefined;
  if (reorder.state === 'saving') {
    return (
      <span
        className="flex h-9 w-7 items-center justify-center"
        data-testid="queued-reorder-saving"
      >
        <Loader2
          size={14}
          className="animate-spin motion-reduce:animate-none text-chatroom-text-muted"
          aria-hidden
        />
      </span>
    );
  }
  return <ReorderHandle messageId={messageId} reorder={reorder} />;
}

/** 9px label shown only on coarse pointers, where icons alone are ambiguous. */
function CoarseLabel({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={`hidden ${chatroomLabelClassName} leading-none pointer-coarse:block`}
    >
      {children}
    </span>
  );
}

/** Lift-mode actions: move within the list, commit, or cancel. */
function ReorderActions({ reorder }: { reorder: QueuedItemReorderProps }) {
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-coarse:size-9"
        disabled={!reorder.canMoveUp}
        onClick={reorder.onMoveUp}
        aria-label="Move up"
        title="Move up"
        data-testid="queued-move-up"
      >
        <ChevronUp />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-coarse:size-9"
        disabled={!reorder.canMoveDown}
        onClick={reorder.onMoveDown}
        aria-label="Move down"
        title={reorder.canMoveDown ? 'Move down' : (reorder.downDisabledTitle ?? 'Already last')}
        data-testid="queued-move-down"
      >
        <ChevronDown />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-coarse:h-9 pointer-coarse:w-auto pointer-coarse:min-w-9 pointer-coarse:flex-col pointer-coarse:gap-0 pointer-coarse:px-1"
        onClick={reorder.onDone}
        aria-label="Done"
        title="Done"
        data-testid="queued-move-done"
      >
        <Check />
        <CoarseLabel>Done</CoarseLabel>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-coarse:h-9 pointer-coarse:w-auto pointer-coarse:min-w-9 pointer-coarse:flex-col pointer-coarse:gap-0 pointer-coarse:px-1"
        onClick={reorder.onCancel}
        aria-label="Cancel"
        title="Cancel"
        data-testid="queued-move-cancel"
      >
        <X />
        <CoarseLabel>Cancel</CoarseLabel>
      </Button>
    </>
  );
}

/**
 * Non-interactive label shown in the trailing slot while a reorder write is in
 * flight — no envelope controls, no delete, so a delete cannot race the write.
 */
function SavingLabel() {
  return (
    <span
      className={`px-1 ${chatroomLabelClassName} text-chatroom-text-muted`}
      data-testid="queued-reorder-saving-label"
    >
      Saving
    </span>
  );
}

/** Trailing controls: reorder actions while lifted, saving label, envelope + delete otherwise. */
function rowActions({
  message,
  reorder,
  onDelete,
}: {
  message: Message;
  reorder: QueuedItemReorderProps | undefined;
  onDelete: () => Promise<void>;
}) {
  switch (reorder?.state) {
    case 'lifted':
      return <ReorderActions reorder={reorder} />;
    case 'saving':
      return <SavingLabel />;
    default:
      return (
        <>
          <QueuedMessageEnvelopeControls message={message} compact />
          <WorkQueueDeleteButton onDelete={onDelete} />
        </>
      );
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

interface QueuedMessageItemProps {
  chatroomId: Id<'chatroom_rooms'>;
  message: Message;
  onDelete: (queuedMessageId: string) => Promise<void>;
  /** Reorder controls. Absent when the list has fewer than two rows. */
  reorder?: QueuedItemReorderProps;
}

/**
 * Sidebar row for a queued chatroom message. Clicking the row opens a detail
 * modal (see `QueuedMessageDetailModal`) that mirrors the layout used by
 * `BacklogItemDetailModal` and `TaskDetailModal`.
 */
export const QueuedMessageItem = memo(function QueuedMessageItem({
  chatroomId,
  message,
  onDelete,
  reorder,
}: QueuedMessageItemProps) {
  const elapsed = useElapsedTime(message._creationTime);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const openModal = useCallback(() => setIsModalOpen(true), []);
  const closeModal = useCallback(() => setIsModalOpen(false), []);
  const handleRowDelete = useCallback(() => onDelete(message._id), [message._id, onDelete]);

  return (
    <>
      <WorkQueueRow
        className={rowStateClassName(reorder?.state, reorder?.dropEdge)}
        rootProps={rowRootProps(message, reorder)}
        leading={handleSlot(message._id, reorder)}
        preview={<WorkQueuePreviewText content={message.content} />}
        meta={metaFor(elapsed, reorder)}
        attachments={attachmentsFor(message)}
        onOpen={openModal}
        actions={rowActions({ message, reorder, onDelete: handleRowDelete })}
      />

      <QueuedMessageDetailModal
        chatroomId={chatroomId}
        message={message}
        isOpen={isModalOpen}
        onClose={closeModal}
        onDelete={onDelete}
      />
    </>
  );
});
