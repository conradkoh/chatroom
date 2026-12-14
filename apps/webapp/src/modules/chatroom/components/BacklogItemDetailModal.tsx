'use client';

// fallow-ignore-file code-duplication

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import {
  Check,
  CornerUpLeft,
  Paperclip,
  ListChecks,
  MoreHorizontal,
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';

import { type BacklogItem, getBacklogStatusBadge, getScoringBadge } from './backlog';
import { chatroomRemarkPlugins } from './chatroomRemarkPlugins';
import {
  DetailModalMarkdownSurface,
  detailModalRichTextEditorProseClassNames,
} from './detail-modal';
import { RichTextEditor, isInteractiveClickTarget } from './detail-modal-shared';
import { ErrorBoundary } from './ErrorBoundary';
import { modalMarkdownComponents } from './markdown-utils';
import { useAttachments } from '../attachments';
import { EphemeralSetupProgress, ProgressFallback } from './run-in-chatroom/EphemeralSetupProgress';
import { requestComposerRunAfterNavigation } from './run-in-chatroom/pendingComposerRun';
import { RUN_SECONDARY_BUTTON } from './run-in-chatroom/runInChatroomButtonStyles';
import { PICKER_COPY, RUN_ACTION_LABEL, WAITING_COPY } from './run-in-chatroom/runInChatroomCopy';
import { PickerFallback, RunInChatroomPicker } from './run-in-chatroom/RunInChatroomPicker';
import { requestComposerFocusAfterNavigation } from '../utils/pendingComposerFocus';

import { reserializeMarkdownBlankLines } from '@/components/markdown-editor/utils/reserializeMarkdownBlankLines';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  FixedModal,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
  FixedModalBody,
} from '@/components/ui/fixed-modal';

type RunPhase = 'view' | 'picker' | 'waiting';

interface BacklogItemDetailModalProps {
  isOpen: boolean;
  item: BacklogItem | null;
  /** The item to keep watching when the list no longer contains it. */
  itemId?: Id<'chatroom_backlog'>;
  /** The chatroom the modal is open in, so a same-room run needs no focus seam. */
  currentChatroomId?: Id<'chatroom_rooms'>;
  onClose: () => void;
}

/**
 * Modal for viewing and acting on a chatroom_backlog item.
 * Supports inline editing, lifecycle mutations, and attaching items to context.
 */
// fallow-ignore-next-line complexity
export function BacklogItemDetailModal({
  isOpen,
  item,
  itemId,
  currentChatroomId,
  onClose,
}: BacklogItemDetailModalProps) {
  const resolvedId = itemId ?? item?._id;
  if (!isOpen || !resolvedId) return null;
  return (
    <BacklogItemDetailForm
      key={resolvedId}
      isOpen
      itemId={resolvedId}
      initialItem={item}
      currentChatroomId={currentChatroomId}
      onClose={onClose}
    />
  );
}

// fallow-ignore-next-line complexity
function BacklogItemDetailForm({
  isOpen,
  itemId,
  initialItem,
  currentChatroomId,
  onClose,
}: {
  isOpen: boolean;
  itemId: Id<'chatroom_backlog'>;
  initialItem: BacklogItem | null;
  currentChatroomId?: Id<'chatroom_rooms'>;
  onClose: () => void;
}) {
  const [isLoading, setIsLoading] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] = useState(initialItem?.content ?? '');
  const [initialClickCoords, setInitialClickCoords] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const { add, isAttached } = useAttachments();
  const router = useRouter();

  // Run in Chatroom state
  const [phase, setPhase] = useState<RunPhase>('view');
  const [selectedChatroomId, setSelectedChatroomId] = useState<Id<'chatroom_rooms'> | null>(null);
  const [requestId, setRequestId] = useState<Id<'chatroom_ephemeralStartRequests'> | null>(null);
  const [runChatroomId, setRunChatroomId] = useState<Id<'chatroom_rooms'> | null>(null);
  const [creating, setCreating] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [runningTarget, setRunningTarget] = useState<Id<'chatroom_rooms'> | null>(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const navigatedRef = useRef(false);
  const creatingRef = useRef(false);
  const retryingRef = useRef(false);
  const runningRef = useRef(false);
  const itemSnapshotRef = useRef(initialItem);

  // Keep watching the item by id: a closed item drops out of the queue lists, and
  // a deleted one must still report instead of navigating.
  const liveItems = useSessionQuery(api.backlog.getBacklogItemsByIds, { itemIds: [itemId] });
  const item = liveItems?.[0] ?? itemSnapshotRef.current;
  const itemMissing = liveItems !== undefined && liveItems.length === 0;

  // Lifecycle mutations
  const markForReview = useSessionMutation(api.backlog.markBacklogItemForReview);
  const completeItem = useSessionMutation(api.backlog.completeBacklogItem);
  const sendBackForRework = useSessionMutation(api.backlog.sendBacklogItemBackForRework);
  const reopenItem = useSessionMutation(api.backlog.reopenBacklogItem);
  const closeItem = useSessionMutation(api.backlog.closeBacklogItem);
  const updateItem = useSessionMutation(api.backlog.updateBacklogItem);
  const deleteItem = useSessionMutation(api.backlog.deleteBacklogItem);

  // Run in Chatroom mutations
  const createEphemeralChatroom = useSessionMutation(api.chatrooms.createEphemeralChatroom);
  const retryEphemeralChatroom = useSessionMutation(api.chatrooms.retryEphemeralChatroom);
  const runBacklogItem = useSessionMutation(api.chatrooms.runBacklogItemInEphemeralChatroom);
  const record = useSessionQuery(api.ephemeralStarts.get, requestId ? { requestId } : 'skip');
  const setupFailed = record?.status === 'failed' || record?.status === 'timed_out';

  /** Cancel an in-progress edit, restoring the source content. */
  const cancelEdit = useCallback(() => {
    if (item) setEditedContent(item.content);
    setIsEditing(false);
    setInitialClickCoords(null);
  }, [item]);

  /** Close-from-chrome: exit edit first (with reset), then close. */
  const dismissFromChrome = useCallback(() => {
    if (isEditing) {
      cancelEdit();
    } else {
      onClose();
    }
  }, [isEditing, cancelEdit, onClose]);

  const handleSave = useCallback(async () => {
    if (!item || !editedContent.trim()) return;
    setIsLoading(true);
    try {
      await updateItem({
        chatroomId: item.chatroomId,
        itemId: item._id,
        content: reserializeMarkdownBlankLines(editedContent),
      });
      setIsEditing(false);
      setInitialClickCoords(null);
    } catch (error) {
      console.error('Failed to save backlog item:', error);
    } finally {
      setIsLoading(false);
    }
  }, [item, editedContent, updateItem]);

  const enterEdit = useCallback((coords?: { left: number; top: number } | null) => {
    setInitialClickCoords(coords ?? null);
    setIsEditing(true);
  }, []);

  const handleMutation = async (fn: () => Promise<unknown>) => {
    setIsLoading(true);
    try {
      await fn();
      onClose();
    } catch (error) {
      console.error('Backlog item action failed:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!item) return;
    setDeleteDialogOpen(false);
    await handleMutation(() => deleteItem({ chatroomId: item.chatroomId, itemId: item._id }));
  };

  const handleAttach = () => {
    if (!item) return;
    add({ type: 'backlog', id: item._id, content: item.content });
  };

  /** Close from the chrome: back one phase, confirm during setup, or close. */
  const requestClose = useCallback(() => {
    // A run mutation's response decides the landing; closing now loses it.
    if (runningTarget !== null) return;
    if (phase === 'waiting') {
      if (setupFailed) {
        onClose();
        return;
      }
      setCloseConfirmOpen(true);
      return;
    }
    if (phase === 'picker') {
      setPhase('view');
      setRunError(null);
      return;
    }
    dismissFromChrome();
  }, [phase, runningTarget, setupFailed, dismissFromChrome, onClose]);

  /** Land in the destination with the item as a draft and the composer focused. */
  // fallow-ignore-next-line complexity
  const landWithDraft = useCallback(
    (chatroomId: Id<'chatroom_rooms'>) => {
      if (navigatedRef.current) return;
      if (!item || item.status !== 'backlog') {
        setRunError(PICKER_COPY.itemGone);
        return;
      }
      navigatedRef.current = true;
      requestComposerRunAfterNavigation({
        chatroomId,
        attachment: { type: 'backlog', id: item._id, content: item.content },
        view: 'messages',
      });
      // A mounted composer in the same room takes the run and focuses itself.
      if (currentChatroomId !== chatroomId) {
        requestComposerFocusAfterNavigation();
      }
      onClose();
      router.push(`/app/chatroom?id=${chatroomId}`);
    },
    [currentChatroomId, item, onClose, router]
  );

  /** Land in a child the backend already ran: no draft, no pending run. */
  const landInRunChatroom = useCallback(
    (chatroomId: Id<'chatroom_rooms'>) => {
      if (navigatedRef.current) return;
      if (!item || item.status !== 'backlog') {
        setRunError(PICKER_COPY.itemGone);
        return;
      }
      navigatedRef.current = true;
      if (currentChatroomId !== chatroomId) {
        requestComposerFocusAfterNavigation();
      }
      onClose();
      router.push(`/app/chatroom?id=${chatroomId}`);
    },
    [currentChatroomId, item, onClose, router]
  );

  // Ready -> land once. A second render must not navigate again.
  useEffect(() => {
    if (phase !== 'waiting' || record?.status !== 'ready' || !runChatroomId) return;
    landInRunChatroom(runChatroomId);
  }, [phase, record?.status, runChatroomId, landInRunChatroom]);

  const openPicker = useCallback(() => {
    setRunError(null);
    setRetryError(null);
    setSelectedChatroomId(null);
    setRunningTarget(null);
    setPhase('picker');
  }, []);

  // fallow-ignore-next-line complexity
  const runExisting = useCallback(async () => {
    if (!selectedChatroomId || runningRef.current) return;
    if (!item || item.status !== 'backlog') {
      setRunError(PICKER_COPY.itemGone);
      return;
    }
    // The main path stays synchronous: it writes the draft and navigates.
    if (selectedChatroomId === item.chatroomId) {
      landWithDraft(selectedChatroomId);
      return;
    }
    runningRef.current = true;
    setRunningTarget(selectedChatroomId);
    setRunError(null);
    try {
      await runBacklogItem({ chatroomId: selectedChatroomId, backlogItemId: item._id });
      landInRunChatroom(selectedChatroomId);
    } catch {
      setRunError(PICKER_COPY.ephemeralRunFailed);
    } finally {
      runningRef.current = false;
      setRunningTarget(null);
    }
  }, [selectedChatroomId, item, runBacklogItem, landWithDraft, landInRunChatroom]);

  // fallow-ignore-next-line complexity
  const createEphemeral = useCallback(async () => {
    if (!item || creatingRef.current) return;
    if (item.status !== 'backlog') {
      setRunError(PICKER_COPY.itemGone);
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setRunError(null);
    setRetryError(null);
    try {
      const result = await createEphemeralChatroom({
        parentChatroomId: item.chatroomId,
        idempotencyKey: crypto.randomUUID(),
        runBacklogItemId: item._id,
      });
      setRunChatroomId(result.chatroomId);
      setRequestId(result.startRequestId);
      setPhase('waiting');
    } catch {
      setRunError(PICKER_COPY.createFailed);
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [item, createEphemeralChatroom]);

  const retrySetup = useCallback(async () => {
    if (!runChatroomId || retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    setRetryError(null);
    try {
      const result = await retryEphemeralChatroom({ chatroomId: runChatroomId });
      setRequestId(result.startRequestId);
    } catch {
      setRetryError(WAITING_COPY.retryFailed);
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [runChatroomId, retryEphemeralChatroom]);

  if (itemMissing) {
    return (
      <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-2xl">
        <FixedModalContent>
          <FixedModalHeader onClose={onClose}>
            <div className="flex items-center gap-2">
              <ListChecks size={16} className="text-chatroom-text-muted" />
              <FixedModalTitle>Backlog Item</FixedModalTitle>
            </div>
          </FixedModalHeader>
          <FixedModalBody className="p-4">
            <p
              data-testid="backlog-item-missing"
              className="text-sm font-bold text-chatroom-text-primary"
            >
              {PICKER_COPY.itemGone}
            </p>
          </FixedModalBody>
          <div className="flex flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong bg-chatroom-bg-surface p-4 flex-shrink-0">
            <button type="button" onClick={onClose} className={RUN_SECONDARY_BUTTON}>
              {WAITING_COPY.close}
            </button>
          </div>
        </FixedModalContent>
      </FixedModal>
    );
  }

  if (!item) return null;

  const badge = getBacklogStatusBadge(item.status);
  const isAttachedToContext = isAttached('backlog', item._id);

  return (
    <FixedModal
      isOpen={isOpen}
      onClose={requestClose}
      maxWidth="max-w-2xl"
      closeOnBackdrop={!isEditing}
    >
      <FixedModalContent>
        <FixedModalHeader onClose={requestClose}>
          <div className="flex items-center gap-2">
            <ListChecks size={16} className="text-chatroom-text-muted" />
            <FixedModalTitle>
              {phase === 'view' ? 'Backlog Item' : RUN_ACTION_LABEL}
            </FixedModalTitle>
            {/* Status Badge */}
            <span
              className={`px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${badge.classes}`}
            >
              {badge.label}
            </span>
            {/* Scoring Badges */}
            {item.priority !== undefined && (
              <span className="px-1 py-0.5 text-[8px] font-bold bg-chatroom-accent/15 text-chatroom-accent">
                P:{item.priority}
              </span>
            )}
            {item.complexity && (
              <span
                className={`px-1 py-0.5 text-[8px] font-bold ${getScoringBadge('complexity', item.complexity).classes}`}
              >
                {getScoringBadge('complexity', item.complexity).label}
              </span>
            )}
            {item.value && (
              <span
                className={`px-1 py-0.5 text-[8px] font-bold ${getScoringBadge('value', item.value).classes}`}
              >
                {getScoringBadge('value', item.value).label}
              </span>
            )}
          </div>
        </FixedModalHeader>

        {phase === 'view' ? (
          <>
            <FixedModalBody className="flex flex-col min-h-0 p-0">
              <div className="flex-1 overflow-hidden min-h-0 flex flex-col">
                {isEditing ? (
                  <RichTextEditor
                    value={editedContent}
                    onChange={setEditedContent}
                    placeholder="Write your markdown here..."
                    onCmdEnter={handleSave}
                    initialClickCoords={initialClickCoords}
                    className="flex-1 flex flex-col min-h-0"
                    proseClassName={detailModalRichTextEditorProseClassNames}
                  />
                ) : (
                  // View mode — read-only markdown; click to edit for backlog status
                  <DetailModalMarkdownSurface
                    data-testid="backlog-detail-view-body"
                    interactive={item.status === 'backlog'}
                    onClick={
                      item.status === 'backlog'
                        ? (e) => {
                            if (isInteractiveClickTarget(e.target)) return;
                            enterEdit({ left: e.clientX, top: e.clientY });
                          }
                        : undefined
                    }
                    onKeyDown={
                      item.status === 'backlog'
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setInitialClickCoords(null);
                              enterEdit(null);
                            }
                          }
                        : undefined
                    }
                    role={item.status === 'backlog' ? 'button' : undefined}
                    tabIndex={item.status === 'backlog' ? 0 : undefined}
                    proseClassName={detailModalRichTextEditorProseClassNames}
                  >
                    <Markdown
                      remarkPlugins={chatroomRemarkPlugins}
                      components={modalMarkdownComponents}
                    >
                      {item.content}
                    </Markdown>
                  </DetailModalMarkdownSurface>
                )}
              </div>
            </FixedModalBody>

            {/* Footer Actions */}
            <div className="border-t-2 border-chatroom-border-strong bg-chatroom-bg-surface flex flex-wrap items-center gap-2 p-4 flex-shrink-0">
              {isEditing ? (
                // Edit mode: Save + Cancel
                <>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={isLoading || !editedContent.trim()}
                    className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-transparent bg-chatroom-accent text-chatroom-bg-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Check size={12} />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={cancelEdit}
                    disabled={isLoading}
                    className={RUN_SECONDARY_BUTTON}
                  >
                    <X size={12} />
                    Cancel
                  </button>
                </>
              ) : (
                // View mode: Primary action(s) + spacer + Actions dropdown
                <>
                  {/* Primary actions — depend on current status */}
                  {item.status === 'backlog' && (
                    <button
                      type="button"
                      onClick={handleAttach}
                      disabled={isAttachedToContext || isLoading}
                      className={RUN_SECONDARY_BUTTON}
                    >
                      {isAttachedToContext ? <Check size={12} /> : <Paperclip size={12} />}
                      {isAttachedToContext ? 'Attached ✓' : 'Attach to Context'}
                    </button>
                  )}

                  {item.status === 'pending_user_review' && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          handleMutation(() =>
                            completeItem({ chatroomId: item.chatroomId, itemId: item._id })
                          )
                        }
                        disabled={isLoading}
                        className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-chatroom-status-success text-chatroom-status-success hover:bg-chatroom-status-success hover:text-chatroom-bg-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Check size={12} />
                        {isLoading ? 'Working...' : 'Mark Complete'}
                      </button>
                    </>
                  )}

                  {item.status === 'closed' && (
                    <button
                      type="button"
                      onClick={() =>
                        handleMutation(() =>
                          reopenItem({ chatroomId: item.chatroomId, itemId: item._id })
                        )
                      }
                      disabled={isLoading}
                      className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-violet-500 text-violet-500 dark:border-violet-400 dark:text-violet-400 hover:bg-violet-500 hover:text-white dark:hover:bg-violet-400 dark:hover:text-white transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isLoading ? 'Working...' : 'Reopen'}
                    </button>
                  )}

                  {/* Actions cluster: pushed right; the footer wraps on narrow widths */}
                  <div className="ml-auto flex items-center gap-2">
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger
                        disabled={isLoading}
                        className={RUN_SECONDARY_BUTTON}
                        title="More actions"
                      >
                        <MoreHorizontal size={14} />
                        Actions
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-[160px]">
                        {item.status === 'backlog' && (
                          <DropdownMenuItem
                            onClick={() => enterEdit(null)}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Pencil size={14} />
                            Edit
                          </DropdownMenuItem>
                        )}
                        {/* Mark for Review — only for backlog status */}
                        {item.status === 'backlog' && (
                          <DropdownMenuItem
                            onClick={() =>
                              handleMutation(() =>
                                markForReview({ chatroomId: item.chatroomId, itemId: item._id })
                              )
                            }
                            disabled={isLoading}
                            className="flex items-center gap-2 cursor-pointer text-violet-500 dark:text-violet-400"
                          >
                            <Check size={14} />
                            Mark for Review
                          </DropdownMenuItem>
                        )}

                        {/* Attach to Context */}
                        <DropdownMenuItem
                          onClick={handleAttach}
                          disabled={isAttachedToContext}
                          className="flex items-center gap-2 cursor-pointer"
                        >
                          {isAttachedToContext ? <Check size={14} /> : <Paperclip size={14} />}
                          {isAttachedToContext ? 'Attached' : 'Attach to Context'}
                        </DropdownMenuItem>

                        {/* Run in Chatroom — backlog items only, after Attach to Context */}
                        {item.status === 'backlog' && (
                          <DropdownMenuItem
                            data-testid="backlog-run-in-chatroom"
                            onClick={openPicker}
                            disabled={isLoading}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <MessageSquarePlus size={14} />
                            {RUN_ACTION_LABEL}
                          </DropdownMenuItem>
                        )}

                        {/* Return to Backlog — only for pending_user_review */}
                        {item.status === 'pending_user_review' && (
                          <DropdownMenuItem
                            onClick={() =>
                              handleMutation(() =>
                                sendBackForRework({ chatroomId: item.chatroomId, itemId: item._id })
                              )
                            }
                            disabled={isLoading}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <CornerUpLeft size={14} />
                            Return to Backlog
                          </DropdownMenuItem>
                        )}

                        {/* Mark as Complete + Mark as Closed — only for non-closed statuses */}
                        {item.status !== 'closed' && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() =>
                                handleMutation(() =>
                                  completeItem({ chatroomId: item.chatroomId, itemId: item._id })
                                )
                              }
                              disabled={isLoading}
                              className="flex items-center gap-2 cursor-pointer text-chatroom-status-success"
                            >
                              <Check size={14} />
                              Mark as Complete
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                handleMutation(() =>
                                  closeItem({
                                    chatroomId: item.chatroomId,
                                    itemId: item._id,
                                    reason: 'Closed by user from UI',
                                  })
                                )
                              }
                              disabled={isLoading}
                              className="flex items-center gap-2 cursor-pointer text-chatroom-status-error"
                            >
                              <X size={14} />
                              Mark as Closed
                            </DropdownMenuItem>
                          </>
                        )}

                        {/* Permanently delete — available for all statuses */}
                        {item.status === 'closed' && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onClick={() => setDeleteDialogOpen(true)}
                          disabled={isLoading}
                          className="flex items-center gap-2 cursor-pointer text-chatroom-status-error"
                        >
                          <Trash2 size={14} />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </>
              )}
            </div>
          </>
        ) : phase === 'picker' ? (
          <ErrorBoundary
            resetKey={String(retryKey)}
            fallback={
              <PickerFallback
                onRetry={() => setRetryKey((key) => key + 1)}
                onCancel={() => setPhase('view')}
              />
            }
          >
            <RunInChatroomPicker
              chatroomId={item.chatroomId}
              selectedId={selectedChatroomId}
              onSelect={setSelectedChatroomId}
              onCancel={() => setPhase('view')}
              onRun={runExisting}
              onCreate={() => void createEphemeral()}
              creating={creating}
              running={runningTarget !== null}
              runError={runError}
            />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary
            resetKey={String(retryKey)}
            fallback={
              <ProgressFallback
                onRetry={() => setRetryKey((key) => key + 1)}
                onClose={() => setCloseConfirmOpen(true)}
              />
            }
          >
            <EphemeralSetupProgress
              record={record ?? null}
              onClose={() => {
                if (setupFailed) {
                  onClose();
                  return;
                }
                setCloseConfirmOpen(true);
              }}
              onRetry={() => void retrySetup()}
              retrying={retrying}
              notice={runError}
              retryError={retryError}
            />
          </ErrorBoundary>
        )}
      </FixedModalContent>

      {/* Delete confirmation */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete backlog item?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Close during setup: state the cost before leaving. */}
      <AlertDialog open={closeConfirmOpen} onOpenChange={setCloseConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{WAITING_COPY.closeConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{WAITING_COPY.closeConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{WAITING_COPY.keepWaiting}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>{WAITING_COPY.closeDialog}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </FixedModal>
  );
}
