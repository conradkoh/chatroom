'use client';
// fallow-ignore-file complexity

import { api } from '@workspace/backend/convex/_generated/api';
import type { Doc, Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { AlertTriangle, Clock3, ListTodo, Loader2, Trash2 } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';

import { getModelDisplayLabel } from '../../types/machine';
import {
  chatroomIndustrialButtonDestructiveClassName,
  chatroomIndustrialButtonSecondaryClassName,
  chatroomLabelClassName,
} from '../shared/industrialDialogStyles';

import { InlineFeedback, type Feedback } from '@/components/inline-feedback';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog';
import { useFeedback } from '@/hooks/useFeedback';
import { cn } from '@/lib/utils';

type QueueCommand = Doc<'chatroom_machineCommandInbox'>;
type QueueCommandPayload = QueueCommand['command'];

function getCommandTitle(command: QueueCommandPayload): string {
  switch (command.type) {
    case 'agent.requestStart':
      return `Start ${command.role}`;
    case 'agent.restart':
      return `Restart ${command.role}`;
    case 'agent.stop':
      return command.role ? `Stop ${command.role}` : 'Stop agents';
    case 'daemon.gitRefresh':
      return 'Refresh Git state';
    case 'daemon.refreshCapabilities':
      return 'Refresh capabilities';
    case 'daemon.localAction':
      return `Local action: ${command.action}`;
    case 'daemon.pickFolder':
      return 'Pick workspace folder';
    case 'daemon.gitClone':
      return 'Clone repository';
    case 'daemon.syncProjectRoots':
      return 'Sync project roots';
    case 'daemon.ping':
      return 'Daemon ping';
    default:
      throw new Error('Unknown queued command');
  }
}

function getCommandDetail(command: QueueCommandPayload): string | null {
  switch (command.type) {
    case 'agent.requestStart':
    case 'agent.restart':
      return `${command.agentHarness} · ${getModelDisplayLabel(command.model)}`;
    case 'daemon.gitRefresh':
      return command.workingDir;
    case 'daemon.localAction':
      return command.workingDir;
    case 'daemon.gitClone':
      return command.targetPath;
    default:
      return null;
  }
}

function formatQueuedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const day = date.getUTCDate().toString().padStart(2, '0');
  const month = date.toLocaleString('en', { month: 'short', timeZone: 'UTC' });
  const time = date.toISOString().slice(11, 16);
  return `${day} ${month} · ${time} UTC`;
}

/** Flush outcome, including the marked stops the backend refused to delete. */
function flushSummary(deleted: number, retainedStops: number): string {
  const removed = deleted === 1 ? 'Removed 1 queued command' : `Removed ${deleted} queued commands`;
  if (retainedStops === 0) return removed;
  const kept =
    retainedStops === 1
      ? '1 team-switch stop kept until the daemon confirms.'
      : `${retainedStops} team-switch stops kept until the daemon confirms.`;
  return deleted === 0 ? kept : `${removed}. ${kept}`;
}

function statusLabel(command: QueueCommand): string {
  if (command.status === 'processing') return 'Processing';
  if (command.deadline < Date.now()) return 'Expired';
  return 'Pending';
}

interface CommandQueuePanelProps {
  machineId: string | null | undefined;
}

interface CommandQueueSummaryProps {
  machineId: string | null | undefined;
  isLoading: boolean;
  commandCount: number;
  onOpen: () => void;
}

function CommandQueueSummary({
  machineId,
  isLoading,
  commandCount,
  onOpen,
}: CommandQueueSummaryProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!machineId || isLoading}
      className="w-full appearance-none border-0 border-b border-chatroom-border bg-transparent px-3 py-2 text-left transition-colors hover:bg-chatroom-bg-hover focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-chatroom-accent disabled:pointer-events-none disabled:opacity-40"
      aria-label={`Command queue: ${machineId && isLoading ? 'loading' : `${commandCount} queued commands`}`}
      data-testid="command-queue-panel"
    >
      <div className="flex items-center gap-2">
        <ListTodo size={12} className="shrink-0 text-chatroom-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted">
          Command queue
        </span>
        <span
          className={cn(
            'min-w-5 px-1.5 py-0.5 text-center text-[10px] font-bold tabular-nums',
            commandCount > 0
              ? 'bg-chatroom-accent/10 text-chatroom-accent'
              : 'bg-chatroom-bg-tertiary text-chatroom-text-muted'
          )}
          aria-label={`${commandCount} queued commands`}
        >
          {machineId && isLoading ? '…' : commandCount}
        </span>
      </div>
      <p className="mt-1 pl-5 text-[10px] text-chatroom-text-muted">
        {machineId
          ? 'Commands waiting for this machine'
          : 'Select a workspace to inspect its machine'}
      </p>
    </button>
  );
}

interface QueuedCommandRowProps {
  command: QueueCommand;
  isDeleting: boolean;
  isFlushing: boolean;
  onDelete: (commandId: Id<'chatroom_machineCommandInbox'>) => void;
}

const RETAINED_STOP_TITLE = 'Team-switch stop cannot be cleared until the daemon confirms';

function QueuedCommandMetadata({ command }: { command: QueueCommand }) {
  const detail = getCommandDetail(command.command);

  return (
    <>
      {detail && (
        <p className="mt-1 truncate text-[10px] text-chatroom-text-muted" title={detail}>
          {detail}
        </p>
      )}
      <p className="mt-1 flex items-center gap-1 text-[10px] text-chatroom-text-muted/70">
        <Clock3 size={10} aria-hidden="true" />
        {formatQueuedAt(command.createdAt)}
      </p>
    </>
  );
}

function QueuedCommandRow({ command, isDeleting, isFlushing, onDelete }: QueuedCommandRowProps) {
  const label = statusLabel(command);
  const isExpired = label === 'Expired';
  // A marked team-switch stop is a durable barrier: only the daemon's confirmation clears it.
  const isRetainedStop = command.teamSwitchChatroomId !== undefined;

  return (
    <li className="flex items-start gap-3 border-b border-chatroom-border px-5 py-3 last:border-b-0">
      <span
        className={cn(
          'mt-1.5 size-1.5 shrink-0',
          command.status === 'processing'
            ? 'bg-chatroom-status-info'
            : isExpired
              ? 'bg-chatroom-status-warning'
              : 'bg-chatroom-accent'
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs font-semibold text-chatroom-text-primary">
            {getCommandTitle(command.command)}
          </p>
          <span
            className={cn(
              chatroomLabelClassName,
              command.status === 'processing'
                ? 'text-chatroom-status-info'
                : isExpired
                  ? 'text-chatroom-status-warning'
                  : 'text-chatroom-accent'
            )}
          >
            {label}
          </span>
        </div>
        <QueuedCommandMetadata command={command} />
      </div>
      <button
        type="button"
        onClick={() => onDelete(command._id)}
        disabled={isRetainedStop || isDeleting || isFlushing}
        className="mt-0.5 flex size-7 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-status-error/10 hover:text-chatroom-status-error disabled:pointer-events-none disabled:opacity-40"
        title={isRetainedStop ? RETAINED_STOP_TITLE : 'Delete command'}
        aria-label={
          isRetainedStop ? RETAINED_STOP_TITLE : `Delete ${getCommandTitle(command.command)}`
        }
      >
        {isDeleting ? (
          <Loader2
            size={13}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <Trash2 size={13} aria-hidden="true" />
        )}
      </button>
    </li>
  );
}

interface QueuedCommandListProps {
  commands: QueueCommand[];
  isDeleting: (commandId: string) => boolean;
  isFlushing: boolean;
  onDelete: (commandId: Id<'chatroom_machineCommandInbox'>) => void;
}

function QueuedCommandList({ commands, isDeleting, isFlushing, onDelete }: QueuedCommandListProps) {
  if (commands.length === 0) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center px-6 text-center">
        <ListTodo size={22} className="mb-3 text-chatroom-text-muted/60" aria-hidden="true" />
        <p className="text-xs font-medium text-chatroom-text-primary">Queue is clear</p>
        <p className="mt-1 text-xs text-chatroom-text-muted">
          New agent and daemon commands will appear here.
        </p>
      </div>
    );
  }

  return (
    <ul aria-label="Queued commands">
      {commands.map((command) => (
        <QueuedCommandRow
          key={command._id}
          command={command}
          isDeleting={isDeleting(command._id)}
          isFlushing={isFlushing}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}

interface CommandQueueDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isLoading: boolean;
  commands: QueueCommand[];
  commandCount: number;
  isDeleting: (commandId: string) => boolean;
  isFlushing: boolean;
  onDelete: (commandId: Id<'chatroom_machineCommandInbox'>) => void;
  onRequestFlush: () => void;
  queueFeedback: Feedback | null;
  onDismissQueueFeedback: () => void;
}

function CommandQueueFooter({
  commandCount,
  isFlushing,
  onClose,
  onRequestFlush,
}: Pick<CommandQueueDialogProps, 'commandCount' | 'isFlushing' | 'onRequestFlush'> & {
  onClose: () => void;
}) {
  return (
    <DialogFooter className="px-5 py-3 sm:justify-between">
      <p className="text-[10px] text-chatroom-text-muted">
        {commandCount === 0
          ? 'Nothing to flush'
          : `${commandCount} command${commandCount === 1 ? '' : 's'} queued`}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onClose}
          className={chatroomIndustrialButtonSecondaryClassName}
        >
          Close
        </button>
        <button
          type="button"
          onClick={onRequestFlush}
          disabled={commandCount === 0 || isFlushing}
          className={cn(
            chatroomIndustrialButtonDestructiveClassName,
            'gap-1.5 disabled:cursor-not-allowed disabled:opacity-50'
          )}
        >
          <Trash2 size={13} aria-hidden="true" />
          Flush queue
        </button>
      </div>
    </DialogFooter>
  );
}

function CommandQueueDialog({
  open,
  onOpenChange,
  isLoading,
  commands,
  commandCount,
  isDeleting,
  isFlushing,
  onDelete,
  onRequestFlush,
  queueFeedback,
  onDismissQueueFeedback,
}: CommandQueueDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(90dvh,40rem)] min-h-0 w-[calc(100vw-2rem)] max-w-lg flex-col gap-0 p-0">
        <DialogHeader className="border-b border-chatroom-border px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <ListTodo size={15} className="text-chatroom-accent" aria-hidden="true" />
            Command queue
            <span className="text-chatroom-text-muted">({commandCount})</span>
          </DialogTitle>
          <DialogDescription>
            Unacknowledged commands for the selected machine. Processing commands may already be in
            flight.
          </DialogDescription>
        </DialogHeader>

        <InlineFeedback
          feedback={queueFeedback}
          onDismiss={onDismissQueueFeedback}
          data-testid="command-queue-feedback"
          className="mx-5 mt-3 shrink-0"
        />

        <DialogScrollBody>
          {isLoading ? (
            <div className="flex min-h-32 items-center justify-center">
              <ChatroomLoader size="md" />
            </div>
          ) : (
            <QueuedCommandList
              commands={commands}
              isDeleting={isDeleting}
              isFlushing={isFlushing}
              onDelete={onDelete}
            />
          )}
        </DialogScrollBody>

        <CommandQueueFooter
          commandCount={commandCount}
          isFlushing={isFlushing}
          onClose={() => onOpenChange(false)}
          onRequestFlush={onRequestFlush}
        />
      </DialogContent>
    </Dialog>
  );
}

interface FlushCommandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commandCount: number;
  isFlushing: boolean;
  onConfirm: () => void;
  flushFeedback: Feedback | null;
  onDismissFlushFeedback: () => void;
}

function FlushCommandDialog({
  open,
  onOpenChange,
  commandCount,
  isFlushing,
  onConfirm,
  flushFeedback,
  onDismissFlushFeedback,
}: FlushCommandDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle size={17} className="text-chatroom-status-error" aria-hidden="true" />
            Flush command queue?
          </AlertDialogTitle>
          <AlertDialogDescription>
            This removes all{' '}
            {commandCount === 1 ? 'queued command' : `${commandCount} queued commands`} for this
            machine, including commands currently marked as processing. Agents that already started
            are not stopped.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <InlineFeedback
          feedback={flushFeedback}
          onDismiss={onDismissFlushFeedback}
          data-testid="flush-error"
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isFlushing}>Cancel</AlertDialogCancel>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isFlushing}
            className={cn(
              chatroomIndustrialButtonDestructiveClassName,
              'gap-1.5 disabled:cursor-not-allowed disabled:opacity-50'
            )}
          >
            {isFlushing && (
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            Flush queue
          </button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface CommandQueuePanelViewProps {
  machineId: string | null | undefined;
  isOpen: boolean;
  isFlushConfirmOpen: boolean;
  isLoading: boolean;
  commands: QueueCommand[];
  commandCount: number;
  isDeleting: (commandId: string) => boolean;
  isFlushing: boolean;
  onOpenChange: (open: boolean) => void;
  onFlushConfirmChange: (open: boolean) => void;
  onDelete: (commandId: Id<'chatroom_machineCommandInbox'>) => void;
  onRequestFlush: () => void;
  onConfirmFlush: () => void;
  queueFeedback: Feedback | null;
  onDismissQueueFeedback: () => void;
  flushFeedback: Feedback | null;
  onDismissFlushFeedback: () => void;
}

function CommandQueuePanelView({
  machineId,
  isOpen,
  isFlushConfirmOpen,
  isLoading,
  commands,
  commandCount,
  isDeleting,
  isFlushing,
  onOpenChange,
  onFlushConfirmChange,
  onDelete,
  onRequestFlush,
  onConfirmFlush,
  queueFeedback,
  onDismissQueueFeedback,
  flushFeedback,
  onDismissFlushFeedback,
}: CommandQueuePanelViewProps) {
  return (
    <>
      <CommandQueueSummary
        machineId={machineId}
        isLoading={isLoading}
        commandCount={commandCount}
        onOpen={() => onOpenChange(true)}
      />
      <CommandQueueDialog
        open={isOpen}
        onOpenChange={onOpenChange}
        isLoading={isLoading}
        commands={commands}
        commandCount={commandCount}
        isDeleting={isDeleting}
        isFlushing={isFlushing}
        onDelete={onDelete}
        onRequestFlush={onRequestFlush}
        queueFeedback={queueFeedback}
        onDismissQueueFeedback={onDismissQueueFeedback}
      />
      <FlushCommandDialog
        open={isFlushConfirmOpen}
        onOpenChange={onFlushConfirmChange}
        commandCount={commandCount}
        isFlushing={isFlushing}
        onConfirm={onConfirmFlush}
        flushFeedback={flushFeedback}
        onDismissFlushFeedback={onDismissFlushFeedback}
      />
    </>
  );
}

export const CommandQueuePanel = memo(function CommandQueuePanel({
  machineId,
}: CommandQueuePanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isFlushConfirmOpen, setIsFlushConfirmOpen] = useState(false);
  const [deletingCommandId, setDeletingCommandId] = useState<string | null>(null);
  const [isFlushing, setIsFlushing] = useState(false);
  const {
    feedback: queueFeedback,
    show: showQueueFeedback,
    error: showQueueError,
    clear: clearQueueFeedback,
  } = useFeedback();
  const {
    feedback: flushFeedback,
    error: showFlushError,
    clear: clearFlushFeedback,
  } = useFeedback();
  const commandsResult = useSessionQuery(
    api.daemon.machineCommandInbox.list,
    machineId ? { machineId } : 'skip'
  );
  const deleteCommandMutation = useSessionMutation(api.daemon.machineCommandInbox.deleteCommand);
  const deleteAllMutation = useSessionMutation(api.daemon.machineCommandInbox.deleteAll);

  const commands = useMemo(() => commandsResult ?? [], [commandsResult]);
  const isLoading = !!machineId && commandsResult === undefined;
  const commandCount = commands.length;

  const handleDelete = useCallback(
    async (commandId: Id<'chatroom_machineCommandInbox'>) => {
      clearQueueFeedback();
      setDeletingCommandId(commandId);
      try {
        const result = await deleteCommandMutation({ commandId });
        if (!result.deleted) {
          showQueueFeedback(
            'info',
            'message' in result && result.message
              ? result.message
              : 'This team-switch stop cannot be cleared until the daemon confirms.'
          );
        }
      } catch (error) {
        console.error('Failed to delete queued command:', error);
        showQueueError('Failed to delete command. Please try again.');
      } finally {
        setDeletingCommandId(null);
      }
    },
    [clearQueueFeedback, deleteCommandMutation, showQueueError, showQueueFeedback]
  );

  const handleFlush = useCallback(async () => {
    if (!machineId) return;
    clearQueueFeedback();
    clearFlushFeedback();
    setIsFlushing(true);
    try {
      const result = await deleteAllMutation({ machineId });
      setIsFlushConfirmOpen(false);
      showQueueFeedback('success', flushSummary(result.deletedCount, result.retainedStops));
    } catch (error) {
      console.error('Failed to flush command queue:', error);
      showFlushError('Failed to flush command queue. Please try again.');
    } finally {
      setIsFlushing(false);
    }
  }, [
    clearFlushFeedback,
    clearQueueFeedback,
    deleteAllMutation,
    machineId,
    showFlushError,
    showQueueFeedback,
  ]);

  const handleRequestFlush = useCallback(() => {
    clearFlushFeedback();
    setIsFlushConfirmOpen(true);
  }, [clearFlushFeedback]);

  return (
    <CommandQueuePanelView
      machineId={machineId}
      isOpen={isOpen}
      isFlushConfirmOpen={isFlushConfirmOpen}
      isLoading={isLoading}
      commands={commands}
      commandCount={commandCount}
      isDeleting={(commandId) => deletingCommandId === commandId}
      isFlushing={isFlushing}
      onOpenChange={setIsOpen}
      onFlushConfirmChange={setIsFlushConfirmOpen}
      onDelete={(commandId) => void handleDelete(commandId)}
      onRequestFlush={handleRequestFlush}
      onConfirmFlush={() => void handleFlush()}
      queueFeedback={queueFeedback}
      onDismissQueueFeedback={clearQueueFeedback}
      flushFeedback={flushFeedback}
      onDismissFlushFeedback={clearFlushFeedback}
    />
  );
});
