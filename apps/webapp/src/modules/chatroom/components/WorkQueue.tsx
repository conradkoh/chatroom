'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  hasActiveWorkQueueTask,
  needsManualQueuePromotion,
} from '@workspace/shared/domain/entities/work-queue';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import {
  Plus,
  Play,
  ClipboardCheck,
  MoreHorizontal,
  XCircle,
  Clock,
  CheckCheck,
  CircleDot,
  List,
} from 'lucide-react';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';

import { type BacklogItem } from './backlog';
import { BacklogCreateModal } from './BacklogCreateModal';
import { BacklogItemDetailModal } from './BacklogItemDetailModal';
import { QueueFrontMessageModal } from './QueueFrontMessageModal';
import { ReviewPanel } from './ReviewPanel';
import { SIDEBAR_PREVIEW_LIMIT, SidebarSection } from './sidebar/SidebarSection';
import { TaskDetailModal } from './TaskDetailModal';
import { BacklogQueueModal } from './WorkQueue/BacklogQueueModal';
import { CompactBacklogItem } from './WorkQueue/CompactBacklogItem';
import { CurrentTasksModal } from './WorkQueue/CurrentTasksModal';
import { ScheduledPromptsSidebarSection } from '../features/scheduled-prompts/components/ScheduledPromptsSidebarSection';
import type { Message } from '../types/message';
import { PendingReviewBacklogItem } from './WorkQueue/PendingReviewModal/PendingReviewBacklogItem';
import { QueuedMessagesModal } from './WorkQueue/QueuedMessagesModal';
import { ReorderableQueuedList } from './WorkQueue/ReorderableQueuedList';
import { TaskItem } from './WorkQueue/TaskItem';
import type { Task, TaskCounts, WorkQueueProps } from './WorkQueue/types';
import { useQueuedMessageActions } from '../hooks/useQueuedMessageActions';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { useFeedback } from '@/hooks/useFeedback';

export function WorkQueue({ chatroomId, onRegisterActions }: WorkQueueProps) {
  const [isBacklogCreateModalOpen, setIsBacklogCreateModalOpen] = useState(false);
  const [isQueueFrontModalOpen, setIsQueueFrontModalOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [isPendingReviewModalOpen, setIsPendingReviewModalOpen] = useState(false);
  const [isCurrentTasksModalOpen, setIsCurrentTasksModalOpen] = useState(false);
  const [selectedBacklogItemId, setSelectedBacklogItemId] = useState<Id<'chatroom_backlog'> | null>(
    null
  );
  const [isBacklogQueueModalOpen, setIsBacklogQueueModalOpen] = useState(false);
  const [isQueuedMessagesModalOpen, setIsQueuedMessagesModalOpen] = useState(false);

  // One outcome slot for start-next and mark-all-reviewed. Persists until dismissed or the next attempt.
  const {
    feedback: queueFeedback,
    show: showQueueFeedback,
    error: showQueueError,
    clear: clearQueueFeedback,
  } = useFeedback();

  // Register imperative open actions for parent (e.g. command palette)
  useEffect(() => {
    onRegisterActions?.({
      openBacklog: () => setIsBacklogQueueModalOpen(true),
      openPendingReview: () => setIsPendingReviewModalOpen(true),
      openBacklogCreate: () => setIsBacklogCreateModalOpen(true),
    });
  }, [onRegisterActions]);

  // Query tasks
  const tasks = useSessionQuery(api.tasks.listTasks, {
    chatroomId,
    statusFilter: 'active',
    limit: 100, // Match MAX_TASK_LIST_LIMIT from backend
  }) as Task[] | undefined;

  // Keep the open task detail modal's sync record live from the tasks subscription.
  // The selected snapshot stays the content source so an in-place edit still shows immediately.
  const selectedTaskLive =
    selectedTask === null ? undefined : tasks?.find((task) => task._id === selectedTask._id);
  const selectedTaskForModal =
    selectedTask === null ? null : { ...selectedTask, syncFailure: selectedTaskLive?.syncFailure };

  // Query backlog items from the dedicated chatroom_backlog table
  // Only fetch items with status 'backlog' (excludes 'pending_user_review' items shown in the Pending Review section)
  const backlogItemsRaw = useSessionQuery(api.backlog.listBacklogItems, {
    chatroomId,
    statusFilter: 'backlog',
    limit: 100,
  });
  const backlogItems = useMemo(() => (backlogItemsRaw ?? []) as BacklogItem[], [backlogItemsRaw]);

  // Query task counts
  const counts = useSessionQuery(api.tasks.getTaskCounts, {
    chatroomId,
  }) as TaskCounts | undefined;

  // Adapt the task-count query's wire fields into the shared occupancy policy.
  const needsPromotionRaw =
    counts !== undefined &&
    needsManualQueuePromotion({
      hasActiveTask: hasActiveWorkQueueTask({
        pending: counts.pending,
        acknowledged: counts.acknowledged,
        in_progress: counts.in_progress,
      }),
      hasQueuedMessages: counts.queued > 0,
    });

  // Debounce needsPromotion to prevent flashing during normal task transitions.
  // The notice only appears after staying true for 2 seconds.
  const [promotionWindow, setPromotionWindow] = useState({
    chatroomId,
    eligible: needsPromotionRaw,
    token: 0,
  });
  const promotionWindowMatchesInput =
    promotionWindow.chatroomId === chatroomId && promotionWindow.eligible === needsPromotionRaw;
  if (!promotionWindowMatchesInput) {
    setPromotionWindow({
      chatroomId,
      eligible: needsPromotionRaw,
      token: promotionWindow.token + 1,
    });
  }
  const promotionWindowToken = promotionWindow.token;
  const [delayedPromotionToken, setDelayedPromotionToken] = useState<number | null>(null);
  useEffect(() => {
    if (!needsPromotionRaw) return;
    const timer = setTimeout(() => setDelayedPromotionToken(promotionWindowToken), 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [needsPromotionRaw, chatroomId, promotionWindowToken]);
  const effectiveNeedsPromotion =
    needsPromotionRaw &&
    promotionWindowMatchesInput &&
    delayedPromotionToken === promotionWindowToken;

  // Query pending review backlog items from the dedicated chatroom_backlog table
  const pendingReviewBacklogItemsRaw = useSessionQuery(api.backlog.listBacklogItems, {
    chatroomId,
    statusFilter: 'pending_user_review',
    limit: 100,
  });
  const pendingReviewBacklogItems = useMemo(
    () => (pendingReviewBacklogItemsRaw ?? []) as BacklogItem[],
    [pendingReviewBacklogItemsRaw]
  );

  // Derive selectedBacklogItem from live query data to avoid stale state after edits
  const selectedBacklogItem = useMemo(() => {
    if (!selectedBacklogItemId) return null;
    return (
      [...backlogItems, ...pendingReviewBacklogItems].find(
        (item) => item._id === selectedBacklogItemId
      ) ?? null
    );
  }, [selectedBacklogItemId, backlogItems, pendingReviewBacklogItems]);

  // Mutations
  const createBacklogItem = useSessionMutation(api.backlog.createBacklogItem);
  const enqueueMessageAtFront = useSessionMutation(api.messages.enqueueMessageAtFront);
  const handleQueueFrontSubmit = useCallback(
    async (content: string) => {
      clearQueueFeedback();
      await enqueueMessageAtFront({ chatroomId, content });
    },
    [chatroomId, enqueueMessageAtFront, clearQueueFeedback]
  );
  // TODO: remove once convex codegen catches up
  const completeAllPendingReview = useSessionMutation(
    api.backlog.completeAllPendingReviewBacklogItems
  );
  const promoteNextTask = useSessionMutation(api.tasks.promoteNextTask);
  const [isPromoting, setIsPromoting] = useState(false);
  const isPromotingRef = useRef(false);
  const updateUserMessageOrTask = useSessionMutation(api.messages.updateUserMessageOrTask);
  const completeTaskById = useSessionMutation(api.tasks.completeTaskById);
  const deleteUserMessageOrTask = useSessionMutation(api.messages.deleteUserMessageOrTask);
  // Note: cancelTask mutation was removed in Phase 3 backlog cleanup

  // Queued messages mutations
  const { deleteQueuedMessage: handleQueuedDelete } = useQueuedMessageActions();

  // Fetch queued messages
  const queuedMessagesRaw = useSessionQuery(api.messages.listQueued, {
    chatroomId,
  });
  const isQueuedLoading = queuedMessagesRaw === undefined;
  const queuedMessages = (queuedMessagesRaw ?? []) as Message[];

  // Categorize tasks by status
  const categorizedTasks = useMemo(() => {
    // Sort backlog items by updatedAt descending (most recently updated first)
    const sortedBacklog = [...backlogItems].sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      current: (tasks ?? []).filter(
        (t) => t.status === 'pending' || t.status === 'acknowledged' || t.status === 'in_progress'
      ),
      backlog: sortedBacklog,
    };
  }, [tasks, backlogItems]);

  // Handlers
  const handleAddTask = useCallback(
    async (content: string) => {
      await createBacklogItem({
        chatroomId,
        content,
        createdBy: 'user',
      });
    },
    [createBacklogItem, chatroomId]
  );

  const handlePromoteNext = useCallback(async () => {
    if (isPromotingRef.current) return;
    isPromotingRef.current = true;
    setIsPromoting(true);
    clearQueueFeedback();
    try {
      const result = await promoteNextTask({
        chatroomId,
      });
      // Success is not announced: the task state shows it.
      if (result.reason === 'active_task_exists') {
        showQueueFeedback('info', 'A task is already active');
        // `promotion_requested` means the daemon owns the request: the task
        // state shows the result, so announce nothing.
      } else if (result.reason !== 'success' && result.reason !== 'promotion_requested') {
        showQueueFeedback('info', 'No queued tasks remain');
      }
    } catch (error) {
      showQueueError(error instanceof Error ? error.message : 'Failed to start next queued task');
    } finally {
      isPromotingRef.current = false;
      setIsPromoting(false);
    }
  }, [promoteNextTask, chatroomId, clearQueueFeedback, showQueueFeedback, showQueueError]);

  // Modal handlers
  const handleOpenTaskDetail = useCallback((task: Task) => {
    setSelectedTask(task);
  }, []);

  const handleCloseTaskDetail = useCallback(() => {
    setSelectedTask(null);
  }, []);

  const handleModalEdit = useCallback(
    async (taskId: string, content: string) => {
      try {
        await updateUserMessageOrTask({
          type: 'task',
          taskId: taskId as Id<'chatroom_tasks'>,
          content,
        });
        // Update selectedTask with new content to reflect edit immediately
        setSelectedTask((prev) => (prev ? { ...prev, content } : null));
      } catch (error) {
        console.error('Failed to update task:', error);
        throw error; // Re-throw so TaskDetailModal can handle it
      }
    },
    [updateUserMessageOrTask]
  );

  const handleModalForceComplete = useCallback(
    async (taskId: string) => {
      try {
        await completeTaskById({
          taskId: taskId as Id<'chatroom_tasks'>,
          force: true,
        });
      } catch (error) {
        console.error('Failed to force complete task:', error);
        throw error;
      }
    },
    [completeTaskById]
  );

  const handleModalDelete = useCallback(
    async (taskId: string) => {
      await deleteUserMessageOrTask({
        type: 'task',
        taskId: taskId as Id<'chatroom_tasks'>,
      });
    },
    [deleteUserMessageOrTask]
  );

  // Batch close all acknowledged tasks (direct completion in Convex, no daemon command)
  const handleCloseAllAcknowledged = useCallback(async () => {
    if (!categorizedTasks.current) return;

    // Filter for acknowledged tasks
    const acknowledgedTasks = categorizedTasks.current.filter((t) => t.status === 'acknowledged');

    if (acknowledgedTasks.length === 0) {
      console.warn('No acknowledged tasks to close');
      return;
    }

    // One mutation per task: each task commits or fails in its own Convex
    // transaction, so one failure cannot block the other acknowledged tasks.
    const results = await Promise.allSettled(
      acknowledgedTasks.map(async (task) =>
        completeTaskById({
          taskId: task._id as Id<'chatroom_tasks'>,
          force: true,
          direct: true,
        })
      )
    );
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length === 0) {
      console.warn(`Closed ${acknowledgedTasks.length} acknowledged tasks`);
    } else {
      console.error(
        `Closed ${acknowledgedTasks.length - failures.length} of ${acknowledgedTasks.length} acknowledged tasks`,
        failures
      );
    }
  }, [categorizedTasks, completeTaskById]);

  const handleMarkAllReviewed = useCallback(async () => {
    clearQueueFeedback();
    try {
      await completeAllPendingReview({
        chatroomId,
      });
    } catch {
      showQueueError('Failed to mark items as reviewed');
    }
  }, [completeAllPendingReview, chatroomId, clearQueueFeedback, showQueueError]);

  if (tasks === undefined) {
    return (
      <div className="flex flex-col p-4 text-center text-chatroom-text-muted text-xs">
        Loading...
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {/* Outcome slot: failures and info explanations. Persists until dismissed or the next attempt. */}
      <InlineFeedback
        feedback={queueFeedback}
        onDismiss={clearQueueFeedback}
        data-testid="work-queue-feedback"
        className="mx-2 mt-2 shrink-0"
      />
      {/* Task list — the right sidebar container scrolls, not this component */}
      <div>
        {/* Queue Health Warning - Show when promotion needed */}
        {effectiveNeedsPromotion && (
          <div className="p-3 border-b border-chatroom-border bg-chatroom-status-warning/10">
            <div className="flex items-center justify-between">
              <span className="text-xs text-chatroom-status-warning">
                Queue has tasks but none active
              </span>
              <button
                type="button"
                onClick={handlePromoteNext}
                disabled={isPromoting}
                aria-busy={isPromoting}
                className="flex items-center gap-1 px-2 py-1 text-[10px] font-bold uppercase tracking-wide bg-chatroom-status-warning text-chatroom-bg-primary hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chatroom-status-warning disabled:cursor-wait disabled:opacity-60 transition-colors"
                title="Promote next queued task to pending"
              >
                {!isPromoting && <Play size={10} />}
                {isPromoting ? 'Starting…' : 'Start Next'}
              </button>
            </div>
          </div>
        )}

        <SidebarSection.Root
          title="Current"
          count={categorizedTasks.current.length}
          icon={CircleDot}
          iconClassName="text-chatroom-accent"
          emptyMessage="No current tasks"
          viewMoreCount={Math.max(0, categorizedTasks.current.length - SIDEBAR_PREVIEW_LIMIT)}
          onViewMore={() => setIsCurrentTasksModalOpen(true)}
          action={
            categorizedTasks.current.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  type="button"
                  className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors p-1"
                  title="Actions"
                >
                  <MoreHorizontal size={14} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[160px]">
                  <DropdownMenuItem
                    onClick={handleCloseAllAcknowledged}
                    className="flex items-center gap-2 cursor-pointer text-chatroom-status-error"
                  >
                    <XCircle size={14} />
                    Close All Acknowledged
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : undefined
          }
        >
          {categorizedTasks.current.slice(0, SIDEBAR_PREVIEW_LIMIT).map((task) => (
            <TaskItem
              key={task._id}
              task={task}
              isProtected
              onClick={() => handleOpenTaskDetail(task)}
            />
          ))}
        </SidebarSection.Root>

        <SidebarSection.Root
          title="Queued"
          count={queuedMessages.length}
          countLabel={isQueuedLoading ? '…' : undefined}
          icon={Clock}
          iconClassName="text-chatroom-status-slow"
          emptyMessage={isQueuedLoading ? undefined : 'No queued messages'}
          viewMoreCount={Math.max(0, queuedMessages.length - SIDEBAR_PREVIEW_LIMIT)}
          onViewMore={() => setIsQueuedMessagesModalOpen(true)}
          action={
            <button
              type="button"
              onClick={() => setIsQueueFrontModalOpen(true)}
              className="text-chatroom-accent hover:text-chatroom-text-primary transition-colors"
              aria-label="Add message to front of queue"
              title="Add message to front of queue"
              data-testid="queue-front-add-button"
            >
              <Plus size={14} />
            </button>
          }
        >
          {isQueuedLoading ? (
            <SidebarSection.Loading>
              <div className="flex w-full flex-col gap-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            </SidebarSection.Loading>
          ) : (
            <ReorderableQueuedList
              chatroomId={chatroomId}
              messages={queuedMessages.slice(0, SIDEBAR_PREVIEW_LIMIT)}
              enabled
              onDelete={handleQueuedDelete}
              overflowHint={
                queuedMessages.length > SIDEBAR_PREVIEW_LIMIT
                  ? 'Open the full list to move further'
                  : undefined
              }
            />
          )}
        </SidebarSection.Root>

        <ScheduledPromptsSidebarSection chatroomId={chatroomId} />

        <SidebarSection.Root
          title="Pending Review"
          count={pendingReviewBacklogItems.length}
          icon={ClipboardCheck}
          iconClassName="text-chatroom-status-purple"
          emptyMessage="No items pending review"
          viewMoreCount={Math.max(0, pendingReviewBacklogItems.length - SIDEBAR_PREVIEW_LIMIT)}
          onViewMore={() => setIsPendingReviewModalOpen(true)}
          action={
            pendingReviewBacklogItems.length > 0 ? (
              <button
                onClick={handleMarkAllReviewed}
                className="text-chatroom-accent hover:text-chatroom-text-primary transition-colors"
                title="Mark all as reviewed"
              >
                <CheckCheck size={14} />
              </button>
            ) : undefined
          }
        >
          {pendingReviewBacklogItems.slice(0, SIDEBAR_PREVIEW_LIMIT).map((item) => (
            <PendingReviewBacklogItem
              key={item._id}
              item={item}
              onClick={() => setSelectedBacklogItemId(item._id)}
            />
          ))}
        </SidebarSection.Root>

        <SidebarSection.Root
          title="Backlog"
          count={categorizedTasks.backlog.length}
          icon={List}
          emptyMessage="No backlog items"
          viewMoreCount={Math.max(0, categorizedTasks.backlog.length - SIDEBAR_PREVIEW_LIMIT)}
          onViewMore={() => setIsBacklogQueueModalOpen(true)}
          action={
            <button
              onClick={() => setIsBacklogCreateModalOpen(true)}
              className="text-chatroom-accent hover:text-chatroom-text-primary transition-colors"
              title="Add to backlog"
            >
              <Plus size={14} />
            </button>
          }
        >
          {categorizedTasks.backlog.slice(0, SIDEBAR_PREVIEW_LIMIT).map((item) => (
            <CompactBacklogItem
              key={item._id}
              item={item}
              onClick={() => setSelectedBacklogItemId(item._id)}
            />
          ))}
        </SidebarSection.Root>
        {/* End of Backlog Tasks */}
      </div>

      {/* Task detail portal stacks above other modals. */}
      {selectedTaskForModal && (
        <TaskDetailModal
          isOpen={true}
          task={selectedTaskForModal}
          onClose={handleCloseTaskDetail}
          onEdit={handleModalEdit}
          onDelete={handleModalDelete}
          onForceComplete={handleModalForceComplete}
        />
      )}

      {/* Review Panel — Split-pane layout for pending review items */}
      <ReviewPanel
        isOpen={isPendingReviewModalOpen}
        onClose={() => setIsPendingReviewModalOpen(false)}
        chatroomId={chatroomId}
      />

      {/* Current Tasks Modal */}
      {isCurrentTasksModalOpen && (
        <CurrentTasksModal
          tasks={categorizedTasks.current}
          onClose={() => setIsCurrentTasksModalOpen(false)}
          onTaskClick={(task) => {
            handleOpenTaskDetail(task);
          }}
        />
      )}

      {/* Backlog Create Modal */}
      <BacklogCreateModal
        isOpen={isBacklogCreateModalOpen}
        chatroomId={chatroomId}
        onClose={() => setIsBacklogCreateModalOpen(false)}
        onSubmit={handleAddTask}
      />
      <QueueFrontMessageModal
        isOpen={isQueueFrontModalOpen}
        onClose={() => setIsQueueFrontModalOpen(false)}
        onSubmit={handleQueueFrontSubmit}
      />

      {/* Backlog Queue Modal - shows all backlog items */}
      {isBacklogQueueModalOpen && (
        <BacklogQueueModal
          items={categorizedTasks.backlog}
          onClose={() => setIsBacklogQueueModalOpen(false)}
          onItemClick={(item) => {
            setSelectedBacklogItemId(item._id);
          }}
        />
      )}

      {/* Backlog item detail portals after queue so it stacks above the queue modal.
          It stays mounted by id while the live item is reloaded, so a closed or
          deleted item reports instead of vanishing mid-flow. */}
      {selectedBacklogItemId && (
        <BacklogItemDetailModal
          isOpen
          itemId={selectedBacklogItemId}
          item={selectedBacklogItem}
          currentChatroomId={chatroomId}
          onClose={() => setSelectedBacklogItemId(null)}
        />
      )}

      {isQueuedMessagesModalOpen && (
        <QueuedMessagesModal
          chatroomId={chatroomId}
          messages={queuedMessages}
          enabled={!isQueuedLoading}
          onClose={() => setIsQueuedMessagesModalOpen(false)}
          onDelete={handleQueuedDelete}
        />
      )}
    </div>
  );
}
