'use client';

import type { Doc, Id } from '@workspace/backend/convex/_generated/dataModel';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, CheckCircle2, Loader2, Power, PowerOff, Trash2 } from 'lucide-react';
import React, { useCallback, useRef, useState } from 'react';

import { ScheduledPromptDetailDialog } from './ScheduledPromptDetailDialog';
import { useOverlayPortalContainer } from '../../../components/shared/overlayPortalContainer';
import { useOverlayDismissStack } from '../../../hooks/useOverlayDismissStack';
import {
  formatSchedule,
  formatScheduledPromptStatus,
  formatTime,
  getScheduledPromptStatus,
  isFinishedScheduledPromptStatus,
  type ScheduledPromptStatus,
} from '../utils/scheduledPromptFormat';
import { formatScheduledPromptPolicy, scheduledPromptPolicy } from '../utils/scheduledPromptPolicy';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter,
  DrawerClose,
} from '@/components/ui/drawer';
import { Popover, PopoverContent } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { useFeedback } from '@/hooks/useFeedback';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

interface ScheduledPromptCardProps {
  prompt: Pick<
    Doc<'chatroom_scheduledPrompts'>,
    | '_id'
    | 'name'
    | 'prompt'
    | 'scheduleKind'
    | 'intervalMinutes'
    | 'hourUTC'
    | 'minuteUTC'
    | 'runAt'
    | 'disabledReason'
    | 'lastRunAt'
    | 'nextRunAt'
    | 'taskEnvelope'
  >;
  onEdit: (id: Id<'chatroom_scheduledPrompts'>) => void;
  setEnabled: (args: {
    scheduledPromptId: Id<'chatroom_scheduledPrompts'>;
    enabled: boolean;
  }) => Promise<unknown>;
  removePrompt: (args: { scheduledPromptId: Id<'chatroom_scheduledPrompts'> }) => Promise<unknown>;
}

export function ActionsMenuContent({
  showDeleteConfirm,
  setShowDeleteConfirm,
  onEdit,
  onDelete,
  isDeleting,
  isArchiveDisabled,
  canEdit,
  onClose,
}: {
  showDeleteConfirm: boolean;
  setShowDeleteConfirm: (v: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  isDeleting: boolean;
  isArchiveDisabled: boolean;
  /** Finished rows are immutable history, so Edit is hidden for them. */
  canEdit: boolean;
  onClose: () => void;
}) {
  return (
    <>
      {canEdit && (
        <Button
          variant="outline"
          size="sm"
          className="w-full text-xs justify-start"
          onClick={() => {
            onEdit();
            onClose();
          }}
        >
          Edit
        </Button>
      )}
      {showDeleteConfirm ? (
        <div className="flex gap-2">
          <Button
            variant="destructive"
            size="sm"
            className={`flex-1 px-4 py-2 ${chatroomLabelClassName}`}
            onClick={onDelete}
            disabled={isDeleting}
          >
            {isDeleting ? (
              <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />
            ) : (
              'Confirm Delete'
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="flex-1 text-xs"
            onClick={() => setShowDeleteConfirm(false)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-xs justify-start text-chatroom-status-error hover:text-chatroom-status-error/80"
          onClick={() => setShowDeleteConfirm(true)}
          disabled={isArchiveDisabled}
        >
          <Trash2 size={12} className="mr-2" />
          Delete
        </Button>
      )}
    </>
  );
}

/**
 * Badge styling for every derived status. Finished rows are immutable history,
 * so the map is the single source of badge colour and icon.
 */
const STATUS_BADGE: Record<ScheduledPromptStatus, { className: string; Icon?: LucideIcon }> = {
  active: {
    className: 'bg-chatroom-status-success/10 text-chatroom-status-success',
    Icon: Power,
  },
  disabled: { className: 'bg-chatroom-bg-tertiary text-chatroom-text-muted', Icon: PowerOff },
  archived: {
    className: 'bg-chatroom-status-slow/10 text-chatroom-status-slow',
  },
  completed: {
    className: 'bg-chatroom-bg-tertiary text-chatroom-text-muted',
    Icon: CheckCircle2,
  },
  failed: {
    className: 'bg-chatroom-status-error/10 text-chatroom-status-error',
    Icon: AlertCircle,
  },
};

export function ScheduledPromptCard({
  prompt,
  onEdit,
  setEnabled,
  removePrompt,
}: ScheduledPromptCardProps) {
  const [isToggling, setIsToggling] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const status = getScheduledPromptStatus(prompt);
  const badge = STATUS_BADGE[status];
  const statusLabel = formatScheduledPromptStatus(status);
  const isArchiveDisabled = status === 'archived';
  const isActive = status === 'active';
  const isFinished = isFinishedScheduledPromptStatus(status);
  const isDesktop = useIsDesktop();
  const portalContainer = useOverlayPortalContainer();
  const cardRef = useRef<HTMLDivElement>(null);
  const {
    feedback: scheduleFeedback,
    error: showScheduleError,
    clear: clearScheduleFeedback,
  } = useFeedback();

  useOverlayDismissStack(!isDesktop && actionsOpen, () => setActionsOpen(false));

  const handleDelete = useCallback(async () => {
    setIsDeleting(true);
    try {
      await removePrompt({ scheduledPromptId: prompt._id });
      setActionsOpen(false);
    } finally {
      setIsDeleting(false);
      setShowDeleteConfirm(false);
    }
  }, [prompt._id, removePrompt]);

  const handleCardTap = useCallback(() => {
    if (!isArchiveDisabled) setActionsOpen(true);
  }, [isArchiveDisabled]);

  const handleHistoryClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setDetailOpen(true);
  }, []);

  const displayName =
    prompt.name || prompt.prompt.slice(0, 60) + (prompt.prompt.length > 60 ? '...' : '');

  const editHandler = useCallback(() => {
    onEdit(prompt._id);
  }, [onEdit, prompt._id]);

  const menuContent = (
    <ActionsMenuContent
      showDeleteConfirm={showDeleteConfirm}
      setShowDeleteConfirm={setShowDeleteConfirm}
      onEdit={editHandler}
      onDelete={handleDelete}
      isDeleting={isDeleting}
      isArchiveDisabled={isArchiveDisabled}
      canEdit={!isFinished}
      onClose={() => setActionsOpen(false)}
    />
  );

  return (
    <>
      <div
        ref={cardRef}
        className="border border-chatroom-border rounded-none p-4 bg-chatroom-bg-secondary overflow-hidden min-w-0 cursor-pointer hover:bg-chatroom-bg-hover transition-colors"
        onClick={handleCardTap}
        role="button"
        tabIndex={0}
        data-testid="scheduled-prompt-card"
      >
        <div className="flex items-start justify-between gap-3 min-w-0">
          <span className="text-sm font-bold text-chatroom-text-primary truncate min-w-0 flex-1">
            {displayName}
          </span>
          <span
            className={`inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 rounded-none ${chatroomLabelClassName} ${badge.className}`}
          >
            {badge.Icon && <badge.Icon size={10} />}
            {statusLabel}
          </span>
        </div>

        <p className="text-xs text-chatroom-text-primary truncate mt-2">{prompt.prompt}</p>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 min-w-0">
          <span className="text-[11px] text-chatroom-text-muted break-words">
            {formatSchedule(prompt)}
          </span>
          <span
            data-testid="scheduled-prompt-card-policy"
            className="text-[11px] text-chatroom-text-muted break-words"
          >
            {formatScheduledPromptPolicy(scheduledPromptPolicy(prompt))}
          </span>
          {prompt.lastRunAt && (
            <span className="text-[11px] text-chatroom-text-muted break-words">
              Last run: {formatTime(prompt.lastRunAt)}
            </span>
          )}
          {prompt.nextRunAt && isActive && (
            <span className="text-[11px] text-chatroom-text-muted break-words">
              Next run: {formatTime(prompt.nextRunAt)}
            </span>
          )}
        </div>

        <div className="flex items-end justify-between mt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleHistoryClick}
            className="text-[10px] h-6 px-2 text-chatroom-text-muted hover:text-chatroom-accent"
          >
            View trigger history
          </Button>
          {!isFinished && (
            <Switch
              checked={isActive}
              onCheckedChange={(checked) => {
                if (checked === isActive) return;
                clearScheduleFeedback();
                setIsToggling(true);
                setEnabled({ scheduledPromptId: prompt._id, enabled: checked })
                  .catch((err: { data?: { message?: string } } | undefined) =>
                    showScheduleError(err?.data?.message ?? 'Failed to update schedule')
                  )
                  .finally(() => setIsToggling(false));
              }}
              disabled={isToggling || isArchiveDisabled}
              onClick={(e: React.MouseEvent) => e.stopPropagation()}
            />
          )}
        </div>
        <InlineFeedback
          feedback={scheduleFeedback}
          variant="text"
          className="mt-2"
          data-testid="scheduled-prompt-card-feedback"
        />
      </div>

      {isDesktop ? (
        <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
          <PopoverContent
            side="bottom"
            align="end"
            className="w-56 p-2"
            anchor={cardRef as React.RefObject<HTMLElement | null>}
          >
            <div className="space-y-2">{menuContent}</div>
          </PopoverContent>
        </Popover>
      ) : (
        <Drawer
          open={actionsOpen}
          onOpenChange={setActionsOpen}
          nested
          repositionInputs={false}
          container={portalContainer ?? undefined}
        >
          <DrawerContent className="rounded-none border-chatroom-border bg-chatroom-bg-secondary">
            <DrawerHeader>
              <DrawerTitle className="text-sm font-bold text-chatroom-text-primary">
                {displayName}
              </DrawerTitle>
            </DrawerHeader>
            <div className="px-4 pb-4 space-y-2">{menuContent}</div>
            <DrawerFooter>
              <DrawerClose asChild>
                <Button variant="ghost" size="sm" className="w-full text-xs">
                  Cancel
                </Button>
              </DrawerClose>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      )}

      {detailOpen && (
        <ScheduledPromptDetailDialog
          open={detailOpen}
          onOpenChange={setDetailOpen}
          scheduledPromptId={prompt._id}
        />
      )}
    </>
  );
}
