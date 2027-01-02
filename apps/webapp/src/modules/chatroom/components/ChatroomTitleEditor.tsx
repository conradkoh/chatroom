'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import {
  ArrowRightLeft,
  CheckCircle,
  ChevronDown,
  ListTree,
  Maximize2,
  Minimize2,
  Monitor,
  PanelRightOpen,
  Pencil,
  Plus,
  Settings,
  User,
} from 'lucide-react';
import { memo, useRef, useState } from 'react';

import { ChatroomFocusModeToggle } from './ChatroomFocusModeToggle';
import { CHATROOM_MENU, CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME } from './chatroomMenuCopy';
import { EPHEMERAL_LISTING, NEW_EPHEMERAL_CHATROOM_LABEL } from './ephemeral/ephemeralCopy';
import { LifecycleConfirmDialog, type LifecycleDialogVariant } from './LifecycleConfirmDialog';
import { useChatroomTitleEditor } from './useChatroomTitleEditor';
import { normalizePastedChatroomName } from '../utils/normalizeChatroomName';

import {
  inlineEditableTitleDisplayClassName,
  inlineEditableTitleInputClassName,
} from '@/components/inline-editable-title/inline-editable-title-styles';
import { InlineEditableTitleEditing } from '@/components/inline-editable-title/InlineEditableTitleEditing';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getLocalManagerUrl } from '@/lib/environment';
import { openExternalUrl } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import {
  getChatroomActivityDescription,
  getChatroomActivityIndicatorClasses,
  getChatroomActivityIndicatorLoadingClasses,
} from '@/modules/chatroom/utils/activityStatusDisplay';

const chatroomTitleDisplayClassName = cn(inlineEditableTitleDisplayClassName, 'text-sm');
const chatroomTitleInputClassName = cn(inlineEditableTitleInputClassName, 'text-sm');

export interface ChatroomTitleEditorProps {
  displayName: string;
  chatroomId: string;
  activityStatus?: ChatroomActivityStatus;
  isDesktop?: boolean;
  onOpenSettings?: () => void;
  onSwitchChatrooms?: () => void;
  onOpenProfile?: () => void;
  focusModeActive?: boolean;
  onEnableFocusMode?: () => void;
  onDisableFocusMode?: () => void;
  onShowAgentsSidebar?: () => void;
  /**
   * Below 1024px the listing sidebar is hidden, so the dashboard supplies this
   * action and the menu offers the sheet. Above 1024px the dashboard omits it.
   */
  onViewEphemeralChatrooms?: () => void;
  /**
   * Below 1024px the dashboard supplies this action and the menu offers New
   * Ephemeral Chatroom. Above 1024px the dashboard omits it.
   */
  onNewEphemeralChatroom?: () => void;
  /** False when the eligibility read fails. The item stays visible and explains itself. */
  newEphemeralDisabled?: boolean;
  /** The one muted eligibility reason line under the item. */
  newEphemeralReason?: string;
  /** False when the chatroom is completed. The menu then omits Mark as Complete. */
  canComplete: boolean;
  /** False while the header shows an ephemeral child composed name. */
  canEditName?: boolean;
  /** Completion confirmation copy. Defaults to the main-room copy. */
  completeVariant?: LifecycleDialogVariant;
}

// fallow-ignore-next-line complexity
export const ChatroomTitleEditor = memo(function ChatroomTitleEditor({
  displayName,
  chatroomId,
  activityStatus,
  isDesktop = false,
  onOpenSettings,
  onSwitchChatrooms,
  onOpenProfile,
  focusModeActive = false,
  onEnableFocusMode,
  onDisableFocusMode,
  onShowAgentsSidebar,
  onViewEphemeralChatrooms,
  onNewEphemeralChatroom,
  newEphemeralDisabled = false,
  newEphemeralReason,
  canComplete,
  canEditName = true,
  completeVariant = 'chatroom',
}: ChatroomTitleEditorProps) {
  const {
    isEditing,
    editedName,
    setEditedName,
    isPending,
    handleStartEdit,
    handleCancel,
    handleSave,
  } = useChatroomTitleEditor(displayName, chatroomId);
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  if (isEditing && canEditName) {
    return (
      <InlineEditableTitleEditing
        editedValue={editedName}
        onEditedValueChange={setEditedName}
        onCancel={handleCancel}
        onSave={() => void handleSave()}
        isPending={isPending}
        maxLength={100}
        placeholder="Enter name..."
        saveButtonTitle="Save name"
        cancelButtonTitle="Cancel"
        inputAriaLabel="Chatroom name"
        inputClassName={chatroomTitleInputClassName}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text');
          if (!pasted.includes('/') && !pasted.includes('\\')) return;
          event.preventDefault();
          setEditedName(normalizePastedChatroomName(pasted));
        }}
      />
    );
  }

  const showFocusModeItem =
    isDesktop && (focusModeActive ? !!onDisableFocusMode : !!onEnableFocusMode);
  const showAgentsItem = !isDesktop && !!onShowAgentsSidebar;
  const showEphemeralItem = !!onViewEphemeralChatrooms;
  const showNewEphemeralItem = !!onNewEphemeralChatroom;
  const showNavSection = !!(
    onSwitchChatrooms ||
    onOpenProfile ||
    showFocusModeItem ||
    showAgentsItem ||
    showEphemeralItem ||
    showNewEphemeralItem
  );

  const showFocusModeToggle = showFocusModeItem;
  const handleToggleFocusMode = () => {
    if (focusModeActive) {
      onDisableFocusMode?.();
      return;
    }
    onEnableFocusMode?.();
  };

  return (
    <div className="flex items-center min-w-0">
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={menuTriggerRef}
          type="button"
          className="flex items-center gap-1.5 min-w-0 cursor-pointer bg-transparent border-0 p-0 hover:text-chatroom-text-secondary transition-colors duration-100 text-chatroom-text-primary outline-none focus:outline-none focus-visible:outline-none"
          title={displayName}
          aria-label={`Chatroom: ${displayName}. Open menu`}
        >
          <span
            className={
              activityStatus
                ? getChatroomActivityIndicatorClasses(activityStatus)
                : getChatroomActivityIndicatorLoadingClasses()
            }
            title={
              activityStatus
                ? getChatroomActivityDescription(activityStatus)
                : 'Loading agent status'
            }
            aria-label={
              activityStatus
                ? getChatroomActivityDescription(activityStatus)
                : 'Loading agent status'
            }
          />
          <span className={chatroomTitleDisplayClassName}>{displayName}</span>
          <ChevronDown size={14} className="shrink-0 text-chatroom-text-muted" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="min-w-[160px]">
          {canEditName && (
            <DropdownMenuItem
              onClick={handleStartEdit}
              className="flex items-center gap-2 cursor-pointer"
            >
              <Pencil size={14} />
              Edit Name
            </DropdownMenuItem>
          )}
          {onOpenSettings && (
            <DropdownMenuItem
              onClick={onOpenSettings}
              className="flex items-center gap-2 cursor-pointer"
            >
              <Settings size={14} />
              Settings
            </DropdownMenuItem>
          )}

          {canComplete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => setCompleteDialogOpen(true)}
                className="flex items-center gap-2 cursor-pointer"
              >
                <CheckCircle size={14} className={CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME} />
                {CHATROOM_MENU.complete}
              </DropdownMenuItem>
            </>
          )}

          {showNavSection && <DropdownMenuSeparator />}

          {onSwitchChatrooms && (
            <DropdownMenuItem
              onClick={onSwitchChatrooms}
              className="flex items-center gap-2 cursor-pointer"
            >
              <ArrowRightLeft size={14} />
              Switch Chatrooms
            </DropdownMenuItem>
          )}

          {showNewEphemeralItem && (
            <DropdownMenuItem
              onClick={onNewEphemeralChatroom}
              disabled={newEphemeralDisabled}
              data-testid="menu-new-ephemeral-chatroom"
              className="flex items-start gap-2 cursor-pointer"
            >
              <Plus size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span className="flex min-w-0 flex-col">
                <span className="whitespace-nowrap">{NEW_EPHEMERAL_CHATROOM_LABEL}</span>
                {newEphemeralReason && (
                  <span
                    data-testid="menu-new-ephemeral-chatroom-reason"
                    className="max-w-[208px] whitespace-normal text-[10px] leading-3 text-chatroom-text-muted"
                  >
                    {newEphemeralReason}
                  </span>
                )}
              </span>
            </DropdownMenuItem>
          )}

          {showEphemeralItem && (
            <DropdownMenuItem
              onClick={onViewEphemeralChatrooms}
              className="flex items-center gap-2 cursor-pointer"
            >
              <ListTree size={14} />
              {EPHEMERAL_LISTING.entry}
            </DropdownMenuItem>
          )}

          {showFocusModeItem && (
            <DropdownMenuItem
              onClick={focusModeActive ? onDisableFocusMode : onEnableFocusMode}
              className="flex items-center gap-2 cursor-pointer"
            >
              {focusModeActive ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
              {focusModeActive ? 'Disable Focus Mode' : 'Enable Focus Mode'}
            </DropdownMenuItem>
          )}

          {showAgentsItem && (
            <DropdownMenuItem
              onClick={onShowAgentsSidebar}
              className="flex items-center gap-2 cursor-pointer"
            >
              <PanelRightOpen size={14} />
              Show Agent Sidebar
            </DropdownMenuItem>
          )}

          {onOpenProfile && (
            <DropdownMenuItem
              onClick={onOpenProfile}
              className="flex items-center gap-2 cursor-pointer"
            >
              <User size={14} />
              User Profile
            </DropdownMenuItem>
          )}

          {(() => {
            const localManagerUrl = getLocalManagerUrl();
            if (!localManagerUrl) return null;
            return (
              <DropdownMenuItem
                onClick={() => openExternalUrl(localManagerUrl)}
                className="flex items-center gap-2 cursor-pointer"
              >
                <Monitor size={14} />
                Chatroom Local Manager
              </DropdownMenuItem>
            );
          })()}
        </DropdownMenuContent>
      </DropdownMenu>
      {showFocusModeToggle && (
        <ChatroomFocusModeToggle
          focusModeActive={focusModeActive}
          onToggle={handleToggleFocusMode}
        />
      )}
      <LifecycleConfirmDialog
        open={completeDialogOpen}
        onOpenChange={setCompleteDialogOpen}
        // The route id is a string; the dialog needs the Convex chatroom row id type.
        chatroomId={chatroomId as Id<'chatroom_rooms'>}
        action="complete"
        variant={completeVariant}
        finalFocus={menuTriggerRef}
      />
    </div>
  );
});
