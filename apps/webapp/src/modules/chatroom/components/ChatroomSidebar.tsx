'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import {
  CheckCircle,
  ChevronDown,
  Eye,
  EyeOff,
  Mail,
  MailOpen,
  MessageSquare,
  Pencil,
  Star,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import React, { memo, useCallback, useMemo, useRef, useState } from 'react';

import { createChatroomSelectKeyDown } from './chatroom-select-keydown';
import { ChatroomBranchLine } from './ChatroomBranchLine';
import {
  CHATROOM_MENU,
  CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME,
  CHATROOM_SENSITIVE_FEEDBACK,
} from './chatroomMenuCopy';
import { ChatroomSidebarAgentActions } from './ChatroomSidebarAgentActions';
import { ChatroomSidebarSkeleton } from './ChatroomSidebarSkeleton';
import { EphemeralChildren } from './ephemeral/EphemeralChildren';
import { getMainChatroomBranch } from './ephemeral/ephemeralRowState';
import { InlineChatroomRenameEditor } from './InlineChatroomRenameEditor';
import { LifecycleConfirmDialog } from './LifecycleConfirmDialog';
import { useInlineChatroomRename, type InlineChatroomRename } from './useInlineChatroomRename';
import type { ChatroomWithStatus } from '../context/ChatroomListingContext';
import { usePrivacyModeActive } from '../context/PrivacyModeContext';
import { InterruptedImportNotice } from '../features/transfer/components/InterruptedImportNotice';
import { useChatroomListingStatuses } from '../hooks/useChatroomListingStatuses';
import { useChatroomStatus } from '../hooks/useChatroomStatus';
import { useReportFeedback } from '../hooks/useReportFeedback';
import {
  getChatroomActivityIndicatorClasses,
  getChatroomActivityIndicatorLoadingClasses,
} from '../utils/activityStatusDisplay';
import type { ReportFeedback } from '../utils/describeAgentOperation';
import { partitionChatroomListing, RECENCY_SECTIONS } from '../utils/partitionChatroomListing';
import { getChatroomDisplayName, isChatroomCompleted } from '../viewModels/chatroomViewModel';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { describeError } from '@/lib/errors';

interface ChatroomSidebarItemProps {
  chatroom: ChatroomWithStatus;
  activeChatroomId?: string | undefined;
  onSelect: (chatroomId: string) => void;
}

interface ChatroomSidebarItemTriggerProps {
  chatroom: ChatroomWithStatus;
  chatroomStatus: ChatroomStatus | undefined;
  displayName: string;
  isActive: boolean;
  showStart: boolean;
  onSelect: (chatroomId: string) => void;
  report: ReportFeedback;
  triggerRef: React.RefObject<HTMLDivElement | null>;
  rename: InlineChatroomRename;
}

function ChatroomSidebarStatusDot({
  chatroomStatus,
}: {
  chatroomStatus: ChatroomStatus | undefined;
}) {
  return (
    <span
      className={
        chatroomStatus
          ? getChatroomActivityIndicatorClasses(chatroomStatus.activityStatus)
          : getChatroomActivityIndicatorLoadingClasses()
      }
    />
  );
}

function ChatroomSidebarItemIdentity({
  chatroom,
  chatroomStatus,
  displayName,
}: Pick<ChatroomSidebarItemTriggerProps, 'chatroom' | 'chatroomStatus' | 'displayName'>) {
  const privacyModeActive = usePrivacyModeActive();
  const branch = getMainChatroomBranch(chatroom, privacyModeActive);

  const unreadDot = chatroom.hasUnread && (
    <span className="w-1.5 h-1.5 bg-chatroom-accent flex-shrink-0" />
  );
  return (
    <>
      <ChatroomSidebarStatusDot chatroomStatus={chatroomStatus} />
      <span className="flex-1 flex items-center gap-1.5 min-w-0 overflow-hidden">
        {branch === null ? (
          <>
            <span className="text-xs font-bold uppercase tracking-wide truncate text-chatroom-text-primary">
              {displayName}
            </span>
            {unreadDot}
          </>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="text-xs font-bold uppercase tracking-wide truncate text-chatroom-text-primary">
                {displayName}
              </span>
              {unreadDot}
            </span>
            <ChatroomBranchLine branch={branch} testId="chatroom-sidebar-item-branch" />
          </span>
        )}
      </span>
      {chatroom.isFavorite && (
        <Star
          size={10}
          className="text-chatroom-status-warning flex-shrink-0"
          fill="currentColor"
        />
      )}
    </>
  );
}

function ChatroomSidebarItemTrigger({
  chatroom,
  chatroomStatus,
  displayName,
  isActive,
  showStart,
  onSelect,
  report,
  triggerRef,
  rename,
}: ChatroomSidebarItemTriggerProps) {
  return (
    <ContextMenuTrigger
      render={
        <div
          ref={triggerRef}
          role="button"
          tabIndex={0}
          className={`w-full cursor-pointer text-left px-3 py-2 flex items-center gap-2 transition-all duration-100 border-b border-chatroom-border ${
            isActive
              ? 'bg-chatroom-bg-hover border-l-2 border-l-chatroom-accent'
              : 'border-l-2 border-l-transparent hover:bg-chatroom-bg-hover hover:border-l-chatroom-border'
          }`}
          onClick={() => onSelect(chatroom._id)}
          onKeyDown={createChatroomSelectKeyDown(() => onSelect(chatroom._id))}
        />
      }
    >
      <ChatroomSidebarItemTriggerBody
        chatroom={chatroom}
        chatroomStatus={chatroomStatus}
        displayName={displayName}
        showStart={showStart}
        report={report}
        rename={rename}
      />
    </ContextMenuTrigger>
  );
}

function ChatroomSidebarItemTriggerBody({
  chatroom,
  chatroomStatus,
  displayName,
  showStart,
  report,
  rename,
}: Pick<
  ChatroomSidebarItemTriggerProps,
  'chatroom' | 'chatroomStatus' | 'displayName' | 'showStart' | 'report' | 'rename'
>) {
  const privacyModeActive = usePrivacyModeActive();
  const showBranchLine = getMainChatroomBranch(chatroom, privacyModeActive) !== null;
  if (rename.isEditing) {
    return (
      <InlineChatroomRenameEditor
        rename={rename}
        hasBranchLine={showBranchLine}
        inputClassName="flex-1 min-w-0 bg-chatroom-bg-tertiary border border-chatroom-border-strong text-chatroom-text-primary px-2 py-0.5 text-xs font-bold uppercase tracking-wide focus:outline-none focus:border-chatroom-accent disabled:opacity-50"
      />
    );
  }
  return (
    <>
      <ChatroomSidebarItemIdentity
        chatroom={chatroom}
        chatroomStatus={chatroomStatus}
        displayName={displayName}
      />
      <ChatroomSidebarAgentActions
        chatroomId={chatroom._id}
        canStop={Boolean(chatroomStatus?.canStop)}
        showStart={showStart}
        isRunning={chatroomStatus?.remoteAgentStatus === 'running'}
        report={report}
      />
    </>
  );
}

function ChatroomSidebarItemMenu({
  isCompleted,
  hasUnread,
  sensitive,
  onRename,
  onToggleReadStatus,
  onToggleSensitive,
  onComplete,
}: {
  isCompleted: boolean;
  hasUnread: boolean;
  sensitive: boolean;
  onRename: () => void;
  onToggleReadStatus: () => void;
  onToggleSensitive: () => void;
  onComplete: () => void;
}) {
  return (
    <ContextMenuContent className="min-w-[160px] rounded-none">
      <ContextMenuItem onSelect={onRename} className="rounded-none">
        <Pencil size={14} />
        {CHATROOM_MENU.rename}
      </ContextMenuItem>
      {!isCompleted && (
        <ContextMenuItem onSelect={onToggleReadStatus} className="rounded-none">
          {hasUnread ? (
            <>
              <MailOpen size={14} />
              {CHATROOM_MENU.markAsRead}
            </>
          ) : (
            <>
              <Mail size={14} />
              {CHATROOM_MENU.markAsUnread}
            </>
          )}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={onToggleSensitive} className="rounded-none">
        {sensitive ? (
          <>
            <Eye size={14} />
            {CHATROOM_MENU.clearSensitive}
          </>
        ) : (
          <>
            <EyeOff size={14} />
            {CHATROOM_MENU.markSensitive}
          </>
        )}
      </ContextMenuItem>
      {!isCompleted && (
        <ContextMenuItem onSelect={onComplete} className="rounded-none">
          <CheckCircle size={14} className={CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME} />
          {CHATROOM_MENU.complete}
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );
}

function shouldShowChatroomStartButton(
  chatroom: ChatroomWithStatus,
  chatroomStatus: ChatroomStatus | undefined
): boolean {
  return (
    chatroom.status !== 'completed' &&
    chatroomStatus !== undefined &&
    (chatroomStatus.remoteAgentStatus === 'stopped' || chatroomStatus.remoteAgentStatus === 'none')
  );
}

const ChatroomSidebarItem = memo(function ChatroomSidebarItem({
  chatroom,
  activeChatroomId,
  onSelect,
}: ChatroomSidebarItemProps) {
  const isActive = chatroom._id === activeChatroomId;
  const displayName = getChatroomDisplayName(chatroom);
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const markAsRead = useSessionMutation(api.chatrooms.markAsRead);
  const markAsUnread = useSessionMutation(api.chatrooms.markAsUnread);
  const setSensitive = useSessionMutation(api.chatrooms.setSensitive);
  const { status: chatroomStatus } = useChatroomStatus(chatroom._id);
  const { feedback, report, clear, show } = useReportFeedback();
  const rename = useInlineChatroomRename({
    // The listing item carries the id as a string; the mutation needs the branded id.
    chatroomId: chatroom._id as Id<'chatroom_rooms'>,
    returnFocusRef: triggerRef,
    onError: (message) => show('error', message),
    onClearError: clear,
  });
  const handleComplete = useCallback(() => {
    setCompleteDialogOpen(true);
  }, []);

  const handleToggleReadStatus = useCallback(async () => {
    try {
      if (chatroom.hasUnread) {
        await markAsRead({
          chatroomId: chatroom._id as Id<'chatroom_rooms'>,
        });
      } else {
        await markAsUnread({
          chatroomId: chatroom._id as Id<'chatroom_rooms'>,
        });
      }
    } catch (error) {
      console.error('Failed to update read status:', error);
    }
  }, [chatroom.hasUnread, chatroom._id, markAsRead, markAsUnread]);

  const handleToggleSensitive = useCallback(async () => {
    clear();
    try {
      await setSensitive({
        chatroomId: chatroom._id as Id<'chatroom_rooms'>,
        sensitive: !chatroom.sensitive,
      });
    } catch (error) {
      show('error', describeError(error, { fallback: CHATROOM_SENSITIVE_FEEDBACK.failed }).message);
    }
  }, [chatroom._id, chatroom.sensitive, clear, setSensitive, show]);

  const isCompleted = isChatroomCompleted(chatroom, chatroomStatus?.state);

  const showStartButton = shouldShowChatroomStartButton(chatroom, chatroomStatus);

  return (
    <>
      <ContextMenu>
        <ChatroomSidebarItemTrigger
          chatroom={chatroom}
          chatroomStatus={chatroomStatus}
          displayName={displayName}
          isActive={isActive}
          showStart={Boolean(showStartButton)}
          onSelect={onSelect}
          report={report}
          triggerRef={triggerRef}
          rename={rename}
        />
        <ChatroomSidebarItemMenu
          isCompleted={isCompleted}
          hasUnread={chatroom.hasUnread}
          sensitive={chatroom.sensitive}
          onRename={() => rename.startEdit(displayName)}
          onToggleReadStatus={handleToggleReadStatus}
          onToggleSensitive={handleToggleSensitive}
          onComplete={handleComplete}
        />
      </ContextMenu>

      <EphemeralChildren
        parentChatroomId={chatroom._id as Id<'chatroom_rooms'>}
        parentDisplayName={displayName}
        activeChatroomId={activeChatroomId}
        onSelect={onSelect}
        finalFocus={triggerRef}
      />

      <InlineFeedback
        feedback={feedback}
        onDismiss={clear}
        data-testid="sidebar-feedback"
        className="mx-2 my-1"
      />

      <LifecycleConfirmDialog
        open={completeDialogOpen}
        onOpenChange={setCompleteDialogOpen}
        chatroomId={chatroom._id as Id<'chatroom_rooms'>}
        action="complete"
      />
    </>
  );
});

interface ChatroomSidebarProps {
  /** Currently active chatroom ID */
  activeChatroomId?: string;
}

/** A clicked row that holds the active style until the route commits the new prop. */
interface PendingSelection {
  chatroomId: string;
  /** The `activeChatroomId` at click time. The pending id expires when the prop changes. */
  fromActiveChatroomId: string | undefined;
}

type SidebarSections = ReturnType<typeof partitionChatroomListing>;
interface ChatroomSidebarContentProps {
  activeChatrooms: SidebarSections['active'];
  recentByRecency: SidebarSections['recentByRecency'];
  completed: SidebarSections['completed'];
  completedExpanded: boolean;
  activeChatroomId?: string;
  onSelect: (chatroomId: string) => void;
  onToggleCompleted: () => void;
}

/**
 * Section headers and rows share one flat keyed list, so a chatroom that moves
 * between sections keeps its DOM node. A section move then preserves focus on
 * the row instead of unmounting the old node and mounting a new one.
 */
function sidebarRows({
  activeChatrooms,
  recentByRecency,
  completed,
  completedExpanded,
  activeChatroomId,
  onSelect,
  onToggleCompleted,
}: ChatroomSidebarContentProps): React.ReactNode[] {
  const rows: React.ReactNode[] = [];
  const itemRows = (chatrooms: ChatroomWithStatus[]) =>
    chatrooms.map((chatroom) => (
      <ChatroomSidebarItem
        key={chatroom._id}
        chatroom={chatroom}
        activeChatroomId={activeChatroomId}
        onSelect={onSelect}
      />
    ));

  if (activeChatrooms.length > 0) {
    rows.push(
      <SidebarSectionHeader
        key="sidebar-section-active"
        label="Active"
        indicatorClassName="bg-chatroom-status-success"
      />
    );
    rows.push(...itemRows(activeChatrooms));
  }

  RECENCY_SECTIONS.forEach(({ key, label }, index) => {
    const chatrooms = recentByRecency[key];
    if (chatrooms.length === 0) return;
    rows.push(
      <SidebarSectionHeader
        key={`sidebar-section-${key}`}
        label={label}
        withTopBorder={activeChatrooms.length > 0 || index > 0}
      />
    );
    rows.push(...itemRows(chatrooms));
  });

  if (completed.length > 0) {
    rows.push(
      <button
        key="sidebar-section-completed"
        className="w-full px-3 py-2 bg-chatroom-bg-tertiary border-t border-chatroom-border flex items-center justify-between hover:bg-chatroom-bg-hover"
        onClick={onToggleCompleted}
      >
        <span className="text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted">
          Completed ({completed.length})
        </span>
        <ChevronDown
          className={`w-3 h-3 text-chatroom-text-muted transition-transform ${completedExpanded ? 'rotate-180' : ''}`}
        />
      </button>
    );
    if (completedExpanded) rows.push(...itemRows(completed));
  }

  return rows;
}

function ChatroomSidebarContent(props: ChatroomSidebarContentProps) {
  return (
    <div className="chatroom-root flex flex-col w-full h-full overflow-hidden bg-chatroom-bg-surface">
      <div className="flex items-center justify-between h-14 px-4 border-b-2 border-chatroom-border">
        <div className="text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
          Chatrooms
        </div>
      </div>
      <InterruptedImportNotice />
      <div className="flex-1 overflow-y-auto">{sidebarRows(props)}</div>
    </div>
  );
}

function SidebarSectionHeader({
  label,
  withTopBorder = false,
  indicatorClassName,
}: {
  label: string;
  withTopBorder?: boolean;
  indicatorClassName?: string;
}) {
  return (
    <div
      className={`px-3 py-2 flex items-center gap-1.5 bg-chatroom-bg-tertiary ${withTopBorder ? 'border-t border-chatroom-border' : ''}`}
    >
      {indicatorClassName ? (
        <span className={`w-1.5 h-1.5 flex-shrink-0 ${indicatorClassName}`} />
      ) : null}
      <span className="text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted">
        {label}
      </span>
    </div>
  );
}

/**
 * Dense sidebar showing all chatrooms with status and unread indicators.
 * Designed for desktop use within the chatroom view to allow quick switching.
 *
 * Sections:
 * - Active: Chatrooms with state 'active' or 'attention', or with a non-completed
 *   ephemeral child in one of those states
 * - Last Day / Last Week / Last Month / Older: Non-active chatrooms grouped by last activity
 * - Completed: Collapsible section for completed chatrooms
 *
 * Favorites are indicated by a star icon on the chatroom item rather than a separate section.
 */
export const ChatroomSidebar = memo(function ChatroomSidebar({
  activeChatroomId,
}: ChatroomSidebarProps) {
  const router = useRouter();
  const { chatrooms, isLoading, statuses, activeEphemeralParentIds } = useChatroomListingStatuses();
  const [completedExpanded, setCompletedExpanded] = useState(false);
  // The clicked row takes the active style at once, until the route commits the
  // new `activeChatroomId` prop. Clear the pending selection permanently on
  // that first prop change. Masking it alone would resurrect the stale
  // highlight when navigation returns to the click-time id. Render-phase
  // adjustment clears it before the committing render paints.
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);
  const [prevActiveChatroomId, setPrevActiveChatroomId] = useState(activeChatroomId);
  if (activeChatroomId !== prevActiveChatroomId) {
    setPrevActiveChatroomId(activeChatroomId);
    setPendingSelection(null);
  }
  const pendingChatroomId =
    pendingSelection !== null && pendingSelection.fromActiveChatroomId === activeChatroomId
      ? pendingSelection.chatroomId
      : null;
  const highlightedChatroomId = pendingChatroomId ?? activeChatroomId;
  // Keep the click callback stable so a pending highlight re-renders only the
  // rows whose active state changes, not every row in the sidebar.
  const selectionRef = useRef({ activeChatroomId, highlightedChatroomId });
  selectionRef.current = { activeChatroomId, highlightedChatroomId };

  // Compute sections
  const { activeChatrooms, recentByRecency, completed } = useMemo(() => {
    if (!chatrooms) {
      return {
        activeChatrooms: [],
        recentByRecency: partitionChatroomListing([], statuses).recentByRecency,
        completed: [],
      };
    }
    const partitioned = partitionChatroomListing(chatrooms, statuses, activeEphemeralParentIds);
    return {
      activeChatrooms: partitioned.active,
      recentByRecency: partitioned.recentByRecency,
      completed: partitioned.completed,
    };
  }, [chatrooms, statuses, activeEphemeralParentIds]);

  const handleSelect = useCallback(
    (chatroomId: string) => {
      const selection = selectionRef.current;
      if (chatroomId === selection.highlightedChatroomId) return;
      setPendingSelection({
        chatroomId,
        fromActiveChatroomId: selection.activeChatroomId,
      });
      router.push(`/app/chatroom?id=${chatroomId}`);
    },
    [router]
  );

  if (isLoading) {
    return <ChatroomSidebarSkeleton />;
  }

  if (!chatrooms || chatrooms.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-6 text-chatroom-text-muted">
        <MessageSquare size={16} className="mb-2 opacity-50" />
        <span className="text-[10px] uppercase tracking-wide">No chatrooms</span>
      </div>
    );
  }

  return (
    <ChatroomSidebarContent
      activeChatrooms={activeChatrooms}
      recentByRecency={recentByRecency}
      completed={completed}
      completedExpanded={completedExpanded}
      activeChatroomId={highlightedChatroomId}
      onSelect={handleSelect}
      onToggleCompleted={() => setCompletedExpanded(!completedExpanded)}
    />
  );
});
