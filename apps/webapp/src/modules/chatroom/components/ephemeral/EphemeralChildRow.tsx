'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import {
  CheckCircle,
  Eye,
  EyeOff,
  GitBranch,
  Mail,
  MailOpen,
  MoreVertical,
  Pencil,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type RefObject,
} from 'react';

import { createChatroomMenuKeyDown, createChatroomSelectKeyDown } from '../chatroom-select-keydown';
import {
  CHATROOM_MENU,
  CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME,
  CHATROOM_SENSITIVE_FEEDBACK,
} from '../chatroomMenuCopy';
import { ChatroomSidebarAgentActions, type AgentControlSize } from '../ChatroomSidebarAgentActions';
import { InlineChatroomRenameEditor } from '../InlineChatroomRenameEditor';
import { LifecycleConfirmDialog } from '../LifecycleConfirmDialog';
import { useInlineChatroomRename, type InlineChatroomRename } from '../useInlineChatroomRename';
import {
  CHILD_ACTIONS,
  EPHEMERAL_CHILD_FEEDBACK,
  EPHEMERAL_CLEANUP_RETRY_LABEL,
} from './ephemeralCopy';
import {
  EPHEMERAL_BRANCH_ICON_SIZE,
  EPHEMERAL_BRANCH_LINE_CLASSES,
  EPHEMERAL_BRANCH_TEXT_CLASSES,
  getEphemeralChildRowModel,
  type EphemeralChildRowModel,
} from './ephemeralRowState';
import type { EphemeralChild } from './types';
import { usePrivacyModeActive } from '../../context/PrivacyModeContext';
import { useReportFeedback } from '../../hooks/useReportFeedback';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { describeError } from '@/lib/errors';

/**
 * Class-only density map. Behaviour is identical in all densities, so no phase
 * rule can drift between the sidebar, the listing and the mobile sheet.
 */
const DENSITY = {
  nested: {
    row: 'group/child pl-3 pr-3 py-1.5 flex items-center gap-2 border-b border-chatroom-border',
    name: 'min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary',
    nameStacked:
      'min-w-0 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary',
    branch: EPHEMERAL_BRANCH_LINE_CLASSES,
    branchText: EPHEMERAL_BRANCH_TEXT_CLASSES,
    branchIcon: EPHEMERAL_BRANCH_ICON_SIZE,
    state: 'flex-shrink-0 text-[9px] font-bold uppercase tracking-wide',
    actions: 'flex flex-shrink-0 items-center gap-0.5',
    action:
      'flex h-5 w-5 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
    note: 'pl-3 pr-3 pb-1.5 text-[9px] uppercase tracking-wide text-chatroom-text-muted truncate',
    icon: 12,
  },
  panel: {
    row: 'group/child flex min-h-14 items-center gap-3 border-b border-chatroom-border px-4 py-2',
    name: 'min-w-0 flex-1 truncate text-[13px] font-bold text-chatroom-text-primary',
    nameStacked: 'min-w-0 truncate text-[13px] font-bold text-chatroom-text-primary',
    branch:
      'flex min-w-0 items-center gap-1.5 leading-4 text-[10px] font-mono uppercase tracking-wider text-chatroom-text-secondary',
    branchText: 'min-w-0 flex-1 truncate',
    branchIcon: 12,
    state: 'shrink-0 text-[10px] font-bold uppercase tracking-wide',
    actions: 'flex flex-shrink-0 items-center gap-1',
    action:
      'flex h-11 w-11 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
    note: 'px-4 pb-2 text-[11px] leading-snug text-chatroom-text-muted line-clamp-2',
    icon: 16,
  },
  listing: {
    row: 'group/child flex min-h-11 items-center gap-2 px-3 py-2',
    name: 'min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary',
    nameStacked:
      'min-w-0 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary',
    branch:
      'flex min-w-0 items-center gap-1 leading-3 text-[10px] font-mono uppercase tracking-wider text-chatroom-text-secondary',
    branchText: 'min-w-0 flex-1 truncate',
    branchIcon: 11,
    state: 'shrink-0 text-[10px] font-bold uppercase tracking-wider',
    actions: 'flex shrink-0 items-center gap-0.5',
    action:
      'flex h-7 w-7 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
    note: 'px-3 pb-2 text-xs leading-4 text-chatroom-text-muted line-clamp-2',
    icon: 14,
  },
} as const;

export type EphemeralChildRowDensity = 'nested' | 'panel' | 'listing';

const AGENT_CONTROL_SIZE: Record<EphemeralChildRowDensity, AgentControlSize> = {
  nested: 'compact',
  panel: 'comfortable',
  listing: 'listing',
};

interface MenuAction {
  key: string;
  label: string;
  Icon: LucideIcon;
  onSelect: () => void;
  /** Icon-only color class. The item text stays neutral. */
  iconClassName?: string;
}

type RowStyles = (typeof DENSITY)[EphemeralChildRowDensity];

function useChildActions(child: EphemeralChild) {
  const feedback = useReportFeedback();
  const retrySetup = useSessionMutation(api.chatrooms.retryEphemeralChatroom);
  const deleteChild = useSessionMutation(api.chatrooms.deleteEphemeralChatroom);
  const markAsRead = useSessionMutation(api.chatrooms.markAsRead);
  const markAsUnread = useSessionMutation(api.chatrooms.markAsUnread);
  const setSensitive = useSessionMutation(api.chatrooms.setSensitive);
  const retryCleanup = useSessionMutation(api.chatrooms.retryEphemeralCompletionCleanup);
  const { show, clear } = feedback;

  const toggleRead = useCallback(() => {
    const call = child.hasUnread ? markAsRead : markAsUnread;
    void call({ chatroomId: child.chatroomId }).catch(() => {
      show('error', EPHEMERAL_CHILD_FEEDBACK.readStatusFailed);
    });
  }, [child.chatroomId, child.hasUnread, markAsRead, markAsUnread, show]);

  const toggleSensitive = useCallback(() => {
    clear();
    // The row's own flag sets the target value, never effectiveSensitive.
    void setSensitive({ chatroomId: child.chatroomId, sensitive: !child.sensitive }).catch(
      (error) => {
        show(
          'error',
          describeError(error, { fallback: CHATROOM_SENSITIVE_FEEDBACK.failed }).message
        );
      }
    );
  }, [child.chatroomId, child.sensitive, clear, setSensitive, show]);

  const cleanup = useCallback(() => {
    void retryCleanup({ chatroomId: child.chatroomId }).catch(() => {
      show('error', EPHEMERAL_CHILD_FEEDBACK.cleanupRetryFailed);
    });
  }, [child.chatroomId, retryCleanup, show]);

  const retryChildSetup = useCallback(() => {
    void retrySetup({ chatroomId: child.chatroomId }).catch(() => {
      show('error', EPHEMERAL_CHILD_FEEDBACK.setupRetryFailed);
    });
  }, [child.chatroomId, retrySetup, show]);

  const retryChildDelete = useCallback(() => {
    void deleteChild({ chatroomId: child.chatroomId }).catch(() => {
      show('error', EPHEMERAL_CHILD_FEEDBACK.deleteRetryFailed);
    });
  }, [child.chatroomId, deleteChild, show]);

  return {
    ...feedback,
    toggleRead,
    toggleSensitive,
    cleanup,
    retrySetup: retryChildSetup,
    retryDelete: retryChildDelete,
  };
}

type ChildActions = ReturnType<typeof useChildActions>;

// fallow-ignore-next-line complexity
function childMenuActions(
  child: EphemeralChild,
  model: EphemeralChildRowModel,
  actions: ChildActions,
  complete: () => void,
  density: EphemeralChildRowDensity,
  onRename?: () => void
): MenuAction[] {
  const items: MenuAction[] = [];
  if (density === 'nested' && model.menu.canRename && onRename)
    items.push({ key: 'rename', label: CHATROOM_MENU.rename, Icon: Pencil, onSelect: onRename });
  if (model.menu.canToggleRead) items.push(readMenuAction(child.hasUnread, actions.toggleRead));
  if (model.menu.canMarkSensitive)
    items.push(sensitiveMenuAction(child.sensitive, actions.toggleSensitive));
  if (model.menu.canComplete)
    items.push({
      key: 'complete',
      label: CHATROOM_MENU.complete,
      Icon: CheckCircle,
      onSelect: complete,
      iconClassName: CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME,
    });
  if (model.menu.canRetryCleanup)
    items.push({
      key: 'cleanup',
      label: EPHEMERAL_CLEANUP_RETRY_LABEL,
      Icon: RotateCcw,
      onSelect: actions.cleanup,
    });
  return items;
}

function readMenuAction(hasUnread: boolean, onSelect: () => void): MenuAction {
  return {
    key: 'read',
    label: hasUnread ? CHATROOM_MENU.markAsRead : CHATROOM_MENU.markAsUnread,
    Icon: hasUnread ? MailOpen : Mail,
    onSelect,
  };
}

function sensitiveMenuAction(isSensitive: boolean, onSelect: () => void): MenuAction {
  return {
    key: 'sensitive',
    label: isSensitive ? CHATROOM_MENU.clearSensitive : CHATROOM_MENU.markSensitive,
    Icon: isSensitive ? Eye : EyeOff,
    onSelect,
  };
}

function ChildMenuItems({
  actions,
  dropdown = false,
}: {
  actions: MenuAction[];
  dropdown?: boolean;
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  return actions.map(({ key, label, Icon, onSelect, iconClassName }) => (
    <Item key={key} onSelect={onSelect} className="flex items-center gap-2 rounded-none">
      <Icon size={14} className={iconClassName} />
      {label}
    </Item>
  ));
}

function DropdownRowMenu({
  actions,
  styles,
  density,
}: {
  actions: MenuAction[];
  styles: RowStyles;
  density: EphemeralChildRowDensity;
}) {
  if (density === 'nested' || actions.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger type="button" aria-label="Chatroom actions" className={styles.action}>
        <MoreVertical size={styles.icon} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px]">
        <ChildMenuItems actions={actions} dropdown />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RowContextMenu({
  enabled,
  open,
  onOpenChange,
  anchor,
  actions,
  children,
}: {
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The row element that positions a row-opened menu. Null keeps the pointer anchor. */
  anchor: HTMLDivElement | null;
  actions: MenuAction[];
  children: React.ReactElement;
}) {
  if (!enabled) return children;
  return (
    <ContextMenu open={open} onOpenChange={onOpenChange}>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent anchor={anchor} className="min-w-[160px] rounded-none">
        <ChildMenuItems actions={actions} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function RowAgentControls({
  child,
  model,
  status,
  actions,
  density,
}: {
  child: EphemeralChild;
  model: EphemeralChildRowModel;
  status: ChatroomStatus | undefined;
  actions: ChildActions;
  density: EphemeralChildRowDensity;
}) {
  if (!model.showAgentControls || status === undefined) return null;
  return (
    <ChatroomSidebarAgentActions
      chatroomId={child.chatroomId}
      canStop={status.canStop}
      showStart={canStart(status)}
      isRunning={status.remoteAgentStatus === 'running'}
      report={actions.report}
      size={AGENT_CONTROL_SIZE[density]}
    />
  );
}

function canStart(status: ChatroomStatus): boolean {
  return status.remoteAgentStatus === 'stopped' || status.remoteAgentStatus === 'none';
}

function RowRecovery({
  model,
  actions,
  styles,
}: {
  model: EphemeralChildRowModel;
  actions: ChildActions;
  styles: RowStyles;
}) {
  const retry = recoveryAction(model, actions);
  if (retry === null) return null;
  return (
    <button
      type="button"
      title={retry.label}
      aria-label={retry.label}
      onClick={retry.onClick}
      className={styles.action}
    >
      <RotateCcw size={styles.icon} />
    </button>
  );
}

function RowControls({
  isEditing,
  child,
  model,
  status,
  actions,
  styles,
  density,
  menuActions,
}: {
  isEditing: boolean;
  child: EphemeralChild;
  model: EphemeralChildRowModel;
  status: ChatroomStatus | undefined;
  actions: ChildActions;
  styles: RowStyles;
  density: EphemeralChildRowDensity;
  menuActions: MenuAction[];
}) {
  if (isEditing) return null;
  return (
    <>
      <RowAgentControls
        child={child}
        model={model}
        status={status}
        actions={actions}
        density={density}
      />
      <RowRecovery model={model} actions={actions} styles={styles} />
      <DropdownRowMenu actions={menuActions} styles={styles} density={density} />
    </>
  );
}

function recoveryAction(model: EphemeralChildRowModel, actions: ChildActions) {
  if (model.showRetrySetup) return { label: CHILD_ACTIONS.retrySetup, onClick: actions.retrySetup };
  if (model.showRetryDelete)
    return { label: CHILD_ACTIONS.retryDelete, onClick: actions.retryDelete };
  return null;
}

function navigationProps(
  name: string,
  model: EphemeralChildRowModel,
  menuOnRow: boolean,
  onOpen: () => void,
  openMenu: () => void,
  warningId: string
): ComponentProps<'div'> {
  const focusable = model.navigable || menuOnRow;
  if (!focusable) return {};
  return focusableNavigationProps(name, model, menuOnRow, onOpen, openMenu, warningId);
}

function focusableNavigationProps(
  name: string,
  model: EphemeralChildRowModel,
  menuOnRow: boolean,
  onOpen: () => void,
  openMenu: () => void,
  warningId: string
) {
  return {
    role: 'button',
    tabIndex: 0,
    'aria-label': rowAccessibleName(name, model),
    'aria-haspopup': rowMenuRole(model),
    'aria-describedby': warningDescription(model, warningId),
    onClick: rowActivation(model, onOpen, openMenu),
    onKeyDown: navigationKeyDown(menuOnRow, rowActivation(model, onOpen, openMenu), openMenu),
  };
}

function rowAccessibleName(name: string, model: EphemeralChildRowModel): string {
  return model.word ? `${name}, ${model.word}` : name;
}

function rowMenuRole(model: EphemeralChildRowModel): 'menu' | undefined {
  return model.navigable ? undefined : 'menu';
}

function warningDescription(model: EphemeralChildRowModel, warningId: string): string | undefined {
  return model.note?.kind === 'warning' ? warningId : undefined;
}

function rowActivation(model: EphemeralChildRowModel, onOpen: () => void, openMenu: () => void) {
  return model.navigable ? onOpen : openMenu;
}

function navigationKeyDown(menuOnRow: boolean, activate: () => void, openMenu: () => void) {
  return menuOnRow
    ? createChatroomMenuKeyDown(activate, openMenu)
    : createChatroomSelectKeyDown(activate);
}

function RowIdentityView({
  name,
  child,
  model,
  styles,
}: {
  name: string;
  child: EphemeralChild;
  model: EphemeralChildRowModel;
  styles: RowStyles;
}) {
  return (
    <>
      {model.branch === null ? (
        <span className={styles.name}>{name}</span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={styles.nameStacked}>{name}</span>
          <span className={styles.branch}>
            <GitBranch
              size={styles.branchIcon}
              aria-hidden
              className="shrink-0 text-chatroom-text-muted"
            />
            <span data-testid="ephemeral-child-branch" className={styles.branchText}>
              {model.branch}
            </span>
          </span>
        </span>
      )}
      {child.hasUnread && <span className="w-1.5 h-1.5 flex-shrink-0 bg-chatroom-accent" />}
      {model.word && (
        <span
          data-testid="ephemeral-child-state"
          className={`${styles.state} ${model.wordClassName}`}
        >
          {model.word}
        </span>
      )}
    </>
  );
}

function RowIdentity({
  nameRef,
  name,
  child,
  model,
  styles,
  navigation,
  rename,
}: {
  nameRef: RefObject<HTMLDivElement | null>;
  name: string;
  child: EphemeralChild;
  model: EphemeralChildRowModel;
  styles: RowStyles;
  navigation: ReturnType<typeof navigationProps>;
  rename: InlineChatroomRename;
}) {
  return (
    <div
      ref={nameRef}
      {...navigation}
      className={`flex min-w-0 flex-1 items-center gap-2 ${navigation.role ? 'cursor-pointer' : ''}`}
    >
      {rename.isEditing ? (
        <InlineChatroomRenameEditor
          rename={rename}
          hasBranchLine={model.branch !== null}
          inputClassName="flex-1 min-w-0 bg-chatroom-bg-tertiary border border-chatroom-border-strong text-chatroom-text-primary px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide focus:outline-none focus:border-chatroom-accent disabled:opacity-50"
        />
      ) : (
        <RowIdentityView name={name} child={child} model={model} styles={styles} />
      )}
    </div>
  );
}

function RowNote({
  model,
  styles,
  warningId,
}: {
  model: EphemeralChildRowModel;
  styles: RowStyles;
  warningId: string;
}) {
  const note = model.note;
  if (note === null) return null;
  return (
    <p
      data-testid={note.testId}
      data-cleanup-state={note.kind === 'cleanup' ? note.cleanupState : undefined}
      id={note.kind === 'warning' ? warningId : undefined}
      className={styles.note}
    >
      {note.text}
    </p>
  );
}

/**
 * Ephemeral rows carry a subtle resting tint so they read apart from their
 * parent chatroom. The row holds one background utility at a time: the active
 * nested row swaps the tint for the hover token, and the panel row stays bare.
 */
const EPHEMERAL_ROW_TINT_CLASSES = 'bg-chatroom-bg-ephemeral';
const ACTIVE_NESTED_ROW_CLASSES = 'bg-chatroom-bg-hover border-l-2 border-l-chatroom-accent';
const INACTIVE_NESTED_ROW_CLASSES = `border-l-2 border-l-transparent ${EPHEMERAL_ROW_TINT_CLASSES}`;

function rowClassName(
  density: EphemeralChildRowDensity,
  styles: RowStyles,
  isActive: boolean
): string {
  if (density === 'nested') {
    return `${styles.row} ${isActive ? ACTIVE_NESTED_ROW_CLASSES : INACTIVE_NESTED_ROW_CLASSES}`;
  }
  if (density === 'listing') return `${styles.row} ${EPHEMERAL_ROW_TINT_CLASSES}`;
  return styles.row;
}

function RowBody({
  model,
  styles,
  isActive,
  density,
  identity,
  controls,
  ...props
}: {
  model: EphemeralChildRowModel;
  styles: RowStyles;
  isActive: boolean;
  density: EphemeralChildRowDensity;
  identity: ReactNode;
  controls: ReactNode;
} & ComponentProps<'div'>) {
  return (
    <div {...props} className={rowClassName(density, styles, isActive)}>
      <span aria-hidden data-testid="ephemeral-child-dot" className={model.indicatorClassName} />
      {identity}
      <span className={styles.actions}>{controls}</span>
    </div>
  );
}

function completedAttribute(completed: boolean) {
  return completed ? 'true' : undefined;
}

/** Render the same child states and actions in the sidebar and mobile sheet. */
export function EphemeralChildRow({
  child,
  status,
  onOpen,
  finalFocus,
  density = 'nested',
  activeChatroomId,
  parentDisplayName,
}: {
  child: EphemeralChild;
  status?: ChatroomStatus | undefined;
  onOpen: () => void;
  finalFocus?: RefObject<HTMLElement | null> | undefined;
  density?: EphemeralChildRowDensity;
  activeChatroomId?: string | undefined;
  /** Parent row display name. Undefined when the parent row is missing. */
  parentDisplayName?: string | undefined;
}) {
  const styles = DENSITY[density];
  const isActive = child.chatroomId === activeChatroomId;
  const privacyModeActive = usePrivacyModeActive();
  const model = getEphemeralChildRowModel(
    child,
    status?.activityStatus,
    privacyModeActive,
    parentDisplayName
  );
  const actions = useChildActions(child);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLDivElement>(null);
  const rename = useInlineChatroomRename({
    chatroomId: child.chatroomId,
    returnFocusRef: nameRef,
    onError: (message) => actions.show('error', message),
    onClearError: actions.clear,
  });
  const menuOnRow = density === 'nested' && model.hasMenu;
  const name = model.displayName;
  const warningId = useId();
  // The row has no pointer position, so a row-opened menu uses the row element as its anchor.
  const openRowMenu = useCallback(() => {
    setMenuAnchor(rowRef.current);
    setMenuOpen(true);
  }, []);
  const navigation = navigationProps(name, model, menuOnRow, onOpen, openRowMenu, warningId);
  const menuActions = childMenuActions(
    child,
    model,
    actions,
    () => setCompleteOpen(true),
    density,
    () => rename.startEdit(name)
  );
  const handleMenuOpenChange = useCallback((open: boolean) => {
    setMenuOpen(open);
    if (!open) {
      setMenuAnchor(null);
      nameRef.current?.focus();
    }
  }, []);

  return (
    <div
      ref={rowRef}
      data-testid="ephemeral-child-row"
      data-chatroom-id={child.chatroomId}
      data-phase={child.phase}
      data-density={density}
      data-completed={completedAttribute(model.completed)}
      data-cleanup-state={child.cleanupState}
    >
      <RowContextMenu
        enabled={menuOnRow}
        open={menuOpen}
        onOpenChange={handleMenuOpenChange}
        anchor={menuAnchor}
        actions={menuActions}
      >
        <RowBody
          model={model}
          styles={styles}
          isActive={isActive}
          density={density}
          identity={
            <RowIdentity
              nameRef={nameRef}
              name={name}
              child={child}
              model={model}
              styles={styles}
              navigation={navigation}
              rename={rename}
            />
          }
          controls={
            <RowControls
              isEditing={rename.isEditing}
              child={child}
              model={model}
              status={status}
              actions={actions}
              styles={styles}
              density={density}
              menuActions={menuActions}
            />
          }
        />
      </RowContextMenu>
      <RowNote model={model} styles={styles} warningId={warningId} />
      <InlineFeedback
        feedback={actions.feedback}
        onDismiss={actions.clear}
        data-testid="ephemeral-child-feedback"
        className="mx-2 my-1"
      />
      <LifecycleConfirmDialog
        open={completeOpen}
        onOpenChange={setCompleteOpen}
        chatroomId={child.chatroomId}
        action="complete"
        variant="ephemeral-child"
        finalFocus={finalFocus}
      />
    </div>
  );
}
