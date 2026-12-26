import { AlertCircle, CloudOff, RefreshCw, Trash2 } from 'lucide-react';

import { describeDeliveryFailure, isDeliveryFailureVisible } from './delivery-failure';
import { describeSyncFailure } from './sync-failure';
import { TaskNewSessionToggle } from './TaskNewSessionToggle';
import type { Task } from './types';
import { getStatusBadge } from './utils';
import { WorkQueuePreviewText } from './WorkQueuePreviewText';
import { MessageAttachmentChips } from '../../attachments';

export interface TaskItemProps {
  task: Task;
  isProtected?: boolean;
  onDelete?: () => void;
  onClick?: () => void;
}

// fallow-ignore-next-line complexity
export function TaskItem({ task, isProtected = false, onDelete, onClick }: TaskItemProps) {
  const badge = getStatusBadge(task.status);

  const isClickable = !!onClick;

  const taskHasAttachments =
    (task.attachedTasks?.length ?? 0) > 0 ||
    (task.attachedBacklogItems?.length ?? 0) > 0 ||
    (task.attachedMessages?.length ?? 0) > 0 ||
    (task.attachedSnippets?.length ?? 0) > 0;

  return (
    <div
      className={`flex items-center gap-2 px-3 py-2 border-b border-chatroom-border last:border-b-0 hover:bg-chatroom-bg-hover transition-colors ${isClickable ? 'cursor-pointer' : ''}`}
      onClick={onClick}
      role={isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      onKeyDown={
        isClickable
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
    >
      <div className="flex-1 min-w-0">
        {/* Status Badge */}
        <div className="flex items-center gap-2 mb-1">
          <span
            className={`px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${badge.classes}`}
          >
            {badge.label}
          </span>
          {task.assignedTo && (
            <span className="text-[9px] text-chatroom-text-muted">→ {task.assignedTo}</span>
          )}
        </div>

        {/* Content - Plain text preview */}
        <WorkQueuePreviewText content={task.content} />

        {/* Attachment chips */}
        {taskHasAttachments && (
          <div className="mt-2" onClick={(e) => e.stopPropagation()}>
            <MessageAttachmentChips
              message={{
                _id: task._id,
                type: 'message',
                senderRole: 'user',
                content: task.content,
                _creationTime: task.createdAt,
                attachedTasks: task.attachedTasks,
                attachedBacklogItems: task.attachedBacklogItems,
                attachedMessages: task.attachedMessages,
                attachedSnippets: task.attachedSnippets,
              }}
            />
          </div>
        )}

        {/* Delivery failure — full-width line at the bottom of the task */}
        {task.deliveryFailure &&
          isDeliveryFailureVisible(task.status, task.deliveryFailure.reason) &&
          (() => {
            const failure = describeDeliveryFailure(task.deliveryFailure.reason);
            return (
              <div className="mt-2">
                <span
                  className="inline-flex items-center gap-1 text-[9px] text-chatroom-status-warning"
                  title={failure.title}
                >
                  <AlertCircle size={10} />
                  {failure.text}
                </span>
              </div>
            );
          })()}

        {/* Task status sync failure — separate from the delivery-failure marker, every status */}
        {task.syncFailure &&
          (() => {
            const sync = describeSyncFailure(task.syncFailure);
            const isRetrying = task.syncFailure.state === 'retrying';
            const SyncIcon = isRetrying ? RefreshCw : CloudOff;
            return (
              <div className="mt-2">
                <span
                  className={`inline-flex items-center gap-1 text-[9px] ${
                    isRetrying ? 'text-chatroom-status-warning' : 'text-chatroom-status-error'
                  }`}
                  title={sync.title}
                >
                  <SyncIcon size={10} />
                  {sync.text}
                </span>
              </div>
            );
          })()}
      </div>

      <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
        {task.status === 'pending' && !isProtected && (
          <TaskNewSessionToggle
            taskId={task._id}
            status={task.status}
            startInNewSession={task.startInNewSession ?? false}
          />
        )}
        {/* Delete — editable tasks only */}
        {!isProtected && onDelete && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="p-1.5 rounded-none hover:bg-chatroom-status-error/10 text-chatroom-status-error transition-colors"
            title="Delete"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
