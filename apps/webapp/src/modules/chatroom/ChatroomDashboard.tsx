'use client';
/* eslint-disable react-hooks/exhaustive-deps, react-you-might-not-need-an-effect/no-event-handler, react-you-might-not-need-an-effect/no-initialize-state, @typescript-eslint/no-explicit-any */

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  normalizeChatroomType,
  type ChatroomType,
} from '@workspace/backend/src/domain/entities/chatroom';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import type { ChatroomStatus as PersistedChatroomStatus } from '@workspace/shared/domain/chatroom-status';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import {
  ArrowLeft,
  Files,
  MessageSquare,
  MessageSquareOff,
  Settings2,
  XCircle,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import type React from 'react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  AttachmentsProvider,
  dispatchComposerPrefill,
  dispatchComposerTextPrefill,
} from './attachments';
import { ActivityBar, type ActivityView } from './components/ActivityBar';
import { AgentPanel } from './components/AgentPanel';
import { ThemeToggleButton } from '../theme/ThemeToggleButton';
import type { CurrentTeamSummary } from './components/AgentSettingsModal';
import { ChatroomDashboardLoadingShell } from './components/ChatroomDashboardLoadingShell';
import {
  ChatroomTitleEditor,
  type ChatroomTitleEditorProps,
} from './components/ChatroomTitleEditor';
import {
  CommandPalette,
  useCommandPaletteCommands,
  WorkspaceCommandsAggregator,
  type SettingsTab,
  type CommandItem,
} from './components/CommandPalette';
import { EphemeralChatroomsSheet } from './components/ephemeral/EphemeralChatroomsSheet';
import { showEphemeralListingEntry } from './components/ephemeral/ephemeralListingEntry';
import {
  resolveEphemeralChildDisplayName,
  type EphemeralChildDisplayName,
} from './components/ephemeral/ephemeralRowState';
import { EphemeralSetupHeader } from './components/ephemeral/EphemeralSetupHeader';
import { NewEphemeralChatroomDialog } from './components/ephemeral/NewEphemeralChatroomDialog';
import { newEphemeralEntryState } from './components/ephemeral/newEphemeralEntry';
import { FileSelectorModal, FilePreviewDialog, useFileSelector } from './components/FileSelector';
import { isBinaryFile } from './components/FileSelector/binaryDetection';
import type { FileEntry } from './components/FileSelector/useFileSelector';
import { MessageInput } from './components/MessageInput';
import { NotificationSoundToggleButton } from './components/NotificationSoundToggleButton';
import { PanelLoadingSpinner } from './components/PanelLoadingSpinner';
import { PrivacyModeToggle } from './components/PrivacyModeToggle';
import { PromptModal } from './components/PromptModal';
import { SavedCommandModal } from './components/SavedCommandModal';
import { Z_LAYOUT_CHROME, Z_PANEL } from './components/shared/overlayLayers';
import { TeamSwitchConfirmDialog } from './components/team/TeamSwitchConfirmDialog';
import { TrioMigrationPromptDialog } from './components/team/TrioMigrationPromptDialog';
import { TerminalOutputPanel } from './components/TerminalOutputPanel';
import { ChatroomMessagesPanel } from './components/timeline/ChatroomMessagesPanel';
import { WorkQueue } from './components/WorkQueue';
import { useChatroomListing, type ListedEphemeralChild } from './context/ChatroomListingContext';
import { ChatroomWorkspaceProvider } from './context/ChatroomWorkspaceContext';
import { useCommandDialogActions } from './context/CommandDialogContext';
import {
  getCommandPaletteOpen,
  getCommandPaletteRunsActive,
  subscribeCommandDialogAnyClose,
  subscribeCommandPaletteRunsActive,
} from './context/commandPaletteController';
import { getActiveContextManagedDialog } from './context/contextManagedDialogsController';
import { PendingFileHighlightProvider } from './context/PendingFileHighlightContext';
import { usePrivacyMode } from './context/PrivacyModeContext';
import { WorkspaceFileLinkProvider } from './context/WorkspaceFileLinkContext';
import { RightSplitPanel } from './explorer-split-panels/RightSplitPanel';
import type { ConversationNavigationActions } from './features/conversation/ConversationPanel';
import { useExplorerSidebarVisible } from './hooks/persistence/useExplorerSidebarVisible';
import { useExplorerSidebarWidth } from './hooks/persistence/useExplorerSidebarWidth';
import { useExplorerSplitPanelSizes } from './hooks/persistence/useExplorerSplitPanelSizes';
import { isValidTwoPaneLayout } from './hooks/twoPaneLayout';
import { useTeamConfigs } from './hooks/use-team-configs';
import { useAgentPanelData } from './hooks/useAgentPanelData';
import { useAgentSidebarOpen } from './hooks/useAgentSidebarOpen';
import { useChatroomLifecycle } from './hooks/useChatroomLifecycle';
import { useChatroomStatus } from './hooks/useChatroomStatus';
import { useChatroomTeamSwitch } from './hooks/useChatroomTeamSwitch';
import { useCommandRunner } from './hooks/useCommandRunner';
import { useCommandRunOutputV2 } from './hooks/useCommandRunOutputV2';
import { useDashboardAgentBulkActions } from './hooks/useDashboardAgentBulkActions';
import { useDashboardSavedCommandDelete } from './hooks/useDashboardSavedCommandDelete';
import { useDashboardWorkspaceRefresh } from './hooks/useDashboardWorkspaceRefresh';
import { useHandoffGitRefresh } from './hooks/useHandoffGitRefresh';
import { useStartAllRemoteAgents } from './hooks/useStartAllRemoteAgents';
import { StartInNewSessionPreferenceProvider } from './hooks/useStartInNewSessionPreference';
import { useTrioMigrationPrompt } from './hooks/useTrioMigrationPrompt';
import { useTwoTapConfirm } from './hooks/useTwoTapConfirm';
import { getLatestAgentConfigByRole } from './lib/latestAgentConfigByRole';
import type { SavedCommand, SavedCommandScope } from './types/savedCommand';
import { ensureRestartAgentRolesConfigured, runAgentRestartBatch } from './utils/agentBulkStart';
import type { ReportFeedback } from './utils/describeAgentOperation';
import { isFocusModeActive } from './utils/focusMode';
import {
  getSelectionPrefillNotice,
  isMessagesComposerVisible,
} from './utils/selectionPrefillNotice';
import { getSetupDecision } from './utils/setupDecision';
import { isMainSetupMode } from './utils/setupModeGate';
import {
  shouldAutoOpenSetupChecklist,
  shouldShowSetupHeaderButton,
} from './utils/trioMigrationGate';
import { getChatroomDisplayName, isChatroomCompleted } from './viewModels/chatroomViewModel';
import { AgenticQueryPanel } from './workspace/components/AgenticQueryPanel';
import { CsvTablePane } from './workspace/components/CsvTablePane';
import { EditorSplitDropOverlay } from './workspace/components/EditorSplitDropOverlay';
import { EditorSplitLayout } from './workspace/components/EditorSplitLayout';
import { ExplorerSidebarResizeHandle } from './workspace/components/ExplorerSidebarResizeHandle';
import { FileContentViewer } from './workspace/components/FileContentViewer';
import type { FileExplorerPanelHandle } from './workspace/components/FileExplorerPanel';
import { FileExplorerPanelLoadingShell } from './workspace/components/FileExplorerPanelLoadingShell';
import { FileTabBar } from './workspace/components/FileTabBar';
import { MarkdownFileEditorPane } from './workspace/components/MarkdownFileEditorPane';
import { MarkdownPreviewPane } from './workspace/components/MarkdownPreviewPane';
import { SourceControlPanel } from './workspace/components/panels/SourceControlPanel';
import {
  WORKSPACE_BOTTOM_BAR_MOBILE_BREAKPOINT_PX,
  WorkspaceBottomBar,
  useWorkspaceBottomBarKeyboardLiftPx,
} from './workspace/components/WorkspaceBottomBar';
import { WorkspaceHeaderRow } from './workspace/components/WorkspaceTabBar';
import { isMarkdownFile, shouldOpenInEditableExplorerPane } from './workspace/file-renderers';
import { useMultiWorkspaceFileSync } from './workspace/files';
import { useFileTreeWatchLease } from './workspace/files/useFileTreeWatchLease';
import { useWorkspaceFileTree } from './workspace/files/useWorkspaceFileTree';
import {
  getFileTreeAutocompleteVisible,
  subscribeFileTreeAutocompleteVisible,
} from './workspace/files/workspaceFileTreeAutocompleteVisible';
import { useAgenticQueryTabOpener } from './workspace/hooks/useAgenticQueryTab';
import { useAgenticSearchShortcut } from './workspace/hooks/useAgenticSearchShortcut';
import { useExplorerTabCloseShortcut } from './workspace/hooks/useExplorerTabCloseShortcut';
import type { AgenticQueryMode, EditorTab, UseFileTabsReturn } from './workspace/hooks/useFileTabs';
import { editorTabKey, isViewTabKey } from './workspace/hooks/useFileTabs';
import { useOpenFileOnRemote } from './workspace/hooks/useOpenFileOnRemote';
import { useWorkspaceGit } from './workspace/hooks/useWorkspaceGit';
import { isEditorExpanded, isPreviewExpanded } from './workspace/utils/editorExpandLayout';
import type { FileLocation } from './workspace/utils/fileLocation';
import { pendingHighlightForLocation } from './workspace/utils/openFileLocation';
import { resolveWorkspaceFileLinkOpenTarget } from './workspace/utils/workspaceFileLink';

import { InlineFeedback, type Feedback } from '@/components/inline-feedback';
import { headerIconButtonClassName } from '@/components/ui/headerIconButtonStyles';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { PromptsProvider } from '@/contexts/PromptsContext';
import { getKeyboardInsetLayoutStyle } from '@/hooks/getKeyboardInsetLayoutStyle';
import { useCopyOwnedFeedback } from '@/hooks/useCopyOwnedFeedback';
import { useFeedback } from '@/hooks/useFeedback';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { useSendLocalAction } from '@/hooks/useSendLocalAction';
import { getAppTitle } from '@/lib/environment';
import { exhaustive } from '@/lib/exhaustive';
import { toRepoHttpsUrl } from '@/lib/git-url';
import { openExternalUrl } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { useSetHeaderPortal } from '@/modules/header/HeaderPortalProvider';

const AgentSettingsModal = dynamic(
  () => import('./components/AgentSettingsModal').then((m) => ({ default: m.AgentSettingsModal })),
  { loading: () => null }
);

const AgentConfigModal = dynamic(
  () =>
    import('./components/AgentPanel/AgentConfigModal').then((m) => ({
      default: m.AgentConfigModal,
    })),
  { loading: () => null }
);

const SetupChecklistModal = dynamic(
  () =>
    import('./components/SetupChecklistModal').then((m) => ({ default: m.SetupChecklistModal })),
  { loading: () => null }
);

const FileExplorerPanel = dynamic(
  () =>
    import('./workspace/components/FileExplorerPanel').then((m) => ({
      default: m.FileExplorerPanel,
    })),
  { loading: () => <FileExplorerPanelLoadingShell /> }
);

const PullRequestsPanel = dynamic(
  () =>
    import('./workspace/components/panels/PullRequestsPanel').then((m) => ({
      default: m.PullRequestsPanel,
    })),
  { loading: () => <PanelLoadingSpinner /> }
);

const ProcessesPanel = dynamic(
  () =>
    import('./workspace/components/panels/ProcessesPanel').then((m) => ({
      default: m.ProcessesPanel,
    })),
  { loading: () => <PanelLoadingSpinner /> }
);

// Constant to indicate "all machines" when stopping agents across all connected machines

/** Minimum time between manual workspace-state refresh requests. */
const REFRESH_COOLDOWN_MS = 5000;

// ─── Teams Config ────────────────────────────────────────────────────────────
// NOTE: For chatroom-themed floating popups/dropdowns, use `@/components/ui/dropdown-menu`.
// For modals and delete confirmations, use `@/components/ui/dialog` and `alert-dialog`.
// Shared tokens: `modules/chatroom/components/shared/industrialDialogStyles.ts`.
// Do NOT use `bg-chatroom-bg-surface` (glassmorphism/semi-transparent) on portaled menus.

interface ChatroomDashboardProps {
  chatroomId: string;
  onBack?: () => void;
  focusModeEnabled?: boolean;
  onSetFocusModeEnabled?: (enabled: boolean) => void;
}

/** Edit target for the saved command modal */
type SavedCommandEditTarget = SavedCommand;

export function ChatroomHeaderBackButton({ onBack }: { onBack?: () => void }) {
  if (!onBack) return null;
  return (
    <button
      type="button"
      className={headerIconButtonClassName}
      onClick={onBack}
      title="Back to chatroom list"
      aria-label="Back to chatroom list"
    >
      <ArrowLeft size={16} />
    </button>
  );
}

const headerSetupButtonClassName = cn(
  headerIconButtonClassName,
  'bg-chatroom-status-warning/15 border-2 border-chatroom-status-warning/30 text-chatroom-status-warning hover:bg-chatroom-status-warning/25 hover:text-chatroom-status-warning hover:border-chatroom-status-warning/50'
);

export function ChatroomHeaderSetupButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className={headerSetupButtonClassName}
      onClick={onClick}
      title="Open setup"
    >
      <Settings2 size={16} />
    </button>
  );
}

function ChatroomHeaderCenter(props: ChatroomTitleEditorProps) {
  return (
    <div className="flex items-center gap-2 min-w-0 max-w-full">
      <ChatroomTitleEditor {...props} />
    </div>
  );
}

/** The child row facts the open display name reads. It excludes the parent link. */
export type OpenChildNameSource = Pick<
  ListedEphemeralChild,
  'name' | 'branch' | 'rememberedBranch' | 'effectiveSensitive' | 'missingParent'
>;

/** The open chatroom displayed-name input: one shape per chatroom kind. */
export type OpenChatroomDisplayNameInput =
  | {
      kind: 'main';
      /** Today's name: chatroom.name || teamName || 'Chatroom'. */
      ownDisplayName: string;
    }
  | {
      kind: 'ephemeral';
      /** The child's stored own name (no team fallback). */
      ownName?: string | undefined;
      childRow?: OpenChildNameSource | undefined;
      parentDisplayName?: string | undefined;
    };

/**
 * The open chatroom displayed name. Ephemeral children read the one child rule
 * with no mask (the open chatroom never masks). Main chatrooms keep today's name.
 */
// fallow-ignore-next-line unused-export, complexity
export function resolveOpenChatroomDisplayName(
  input: OpenChatroomDisplayNameInput
): EphemeralChildDisplayName {
  if (input.kind === 'main') {
    return { displayName: input.ownDisplayName, composed: false };
  }
  return resolveEphemeralChildDisplayName(
    {
      name: input.ownName ?? input.childRow?.name,
      branch: input.childRow?.branch,
      rememberedBranch: input.childRow?.rememberedBranch,
      effectiveSensitive: input.childRow?.effectiveSensitive ?? false,
      missingParent: input.childRow?.missingParent ?? false,
      parentDisplayName: input.parentDisplayName,
    },
    false
  );
}

// ─── Explorer Content Component ───────────────────────────────────────────────
// Extracts shared file explorer UI to eliminate duplication between split/non-split views

const EMPTY_SECONDARY_TAB_KEYS: string[] = [];

interface ExplorerEditorTabContentProps {
  tab: EditorTab;
  workspaceId: string;
  machineId: string;
  workingDir: string;
  autocompleteFiles: FileEntry[];
  hasAutocompleteWorkspace: boolean;
  onAtTriggerActivate: () => void;
  agenticFocusToken: number;
  onAgenticMetaChange: (meta: { title: string; mode: AgenticQueryMode }) => void;
  onAgenticUnavailable: (queryId: string) => void;
  onOpenPreview: (filePath: string) => void;
  onOpenTableView: (filePath: string) => void;
  onSendSelectionToComposer?: (payload: { filePath: string; selectedText: string }) => void;
  onOpenSelectionOnRemote: (filePath: string, selectedText: string) => void;
}

// fallow-ignore-next-line complexity
function areExplorerEditorTabContentPropsEqual(
  prev: ExplorerEditorTabContentProps,
  next: ExplorerEditorTabContentProps
): boolean {
  if (editorTabKey(prev.tab) !== editorTabKey(next.tab)) return false;
  if (prev.machineId !== next.machineId || prev.workingDir !== next.workingDir) return false;

  if (prev.tab.kind === 'preview' || prev.tab.kind === 'table') {
    return next.tab.kind === prev.tab.kind && next.tab.filePath === prev.tab.filePath;
  }

  return (
    prev.workspaceId === next.workspaceId &&
    prev.autocompleteFiles === next.autocompleteFiles &&
    prev.hasAutocompleteWorkspace === next.hasAutocompleteWorkspace &&
    prev.onAtTriggerActivate === next.onAtTriggerActivate &&
    prev.agenticFocusToken === next.agenticFocusToken &&
    prev.onAgenticMetaChange === next.onAgenticMetaChange &&
    prev.onAgenticUnavailable === next.onAgenticUnavailable &&
    prev.onOpenPreview === next.onOpenPreview &&
    prev.onOpenTableView === next.onOpenTableView &&
    prev.onSendSelectionToComposer === next.onSendSelectionToComposer &&
    prev.onOpenSelectionOnRemote === next.onOpenSelectionOnRemote &&
    prev.tab === next.tab
  );
}

// fallow-ignore-next-line complexity
const ExplorerEditorTabContent = memo(function ExplorerEditorTabContent({
  tab,
  workspaceId,
  machineId,
  workingDir,
  autocompleteFiles,
  hasAutocompleteWorkspace,
  onAtTriggerActivate,
  agenticFocusToken,
  onAgenticMetaChange,
  onAgenticUnavailable,
  onOpenPreview,
  onOpenTableView,
  onSendSelectionToComposer,
  onOpenSelectionOnRemote,
}: ExplorerEditorTabContentProps) {
  if (tab.kind === 'agentic-query') {
    return (
      <AgenticQueryPanel
        key={editorTabKey(tab)}
        queryId={tab.queryId}
        mode={tab.mode}
        workspaceId={workspaceId}
        autocompleteFiles={autocompleteFiles}
        hasAutocompleteWorkspace={hasAutocompleteWorkspace}
        onAtTriggerActivate={onAtTriggerActivate}
        focusToken={agenticFocusToken}
        onMetaChange={onAgenticMetaChange}
        onUnavailable={() => onAgenticUnavailable(tab.queryId)}
      />
    );
  }
  if (tab.kind === 'file') {
    if (isBinaryFile(tab.filePath)) {
      return (
        <FileContentViewer
          key={tab.filePath}
          machineId={machineId}
          workingDir={workingDir}
          filePath={tab.filePath}
          onSendSelectionToComposer={onSendSelectionToComposer}
          onOpenPreview={onOpenPreview}
          onOpenTableView={onOpenTableView}
          onOpenSelectionOnRemote={onOpenSelectionOnRemote}
        />
      );
    }
    if (shouldOpenInEditableExplorerPane(tab.filePath)) {
      return (
        <MarkdownFileEditorPane
          key={tab.filePath}
          machineId={machineId}
          workingDir={workingDir}
          filePath={tab.filePath}
          onSendSelectionToComposer={onSendSelectionToComposer}
          onOpenPreview={onOpenPreview}
          onOpenSelectionOnRemote={onOpenSelectionOnRemote}
        />
      );
    }
    return (
      <FileContentViewer
        key={tab.filePath}
        machineId={machineId}
        workingDir={workingDir}
        filePath={tab.filePath}
        onSendSelectionToComposer={onSendSelectionToComposer}
        onOpenPreview={onOpenPreview}
        onOpenTableView={onOpenTableView}
        onOpenSelectionOnRemote={onOpenSelectionOnRemote}
      />
    );
  }
  if (tab.kind === 'preview') {
    return (
      <MarkdownPreviewPane
        key={editorTabKey(tab)}
        machineId={machineId}
        workingDir={workingDir}
        filePath={tab.filePath}
      />
    );
  }
  if (tab.kind === 'table') {
    return (
      <CsvTablePane
        key={editorTabKey(tab)}
        machineId={machineId}
        workingDir={workingDir}
        filePath={tab.filePath}
      />
    );
  }
  return null;
}, areExplorerEditorTabContentPropsEqual);

interface ExplorerContentProps {
  fileTabs: UseFileTabsReturn;
  activeWorkspace: {
    workspaceId: string | null;
    machineId: string | null;
    workingDir: string | null;
  } | null;
  autocompleteFiles: FileEntry[];
  hasAutocompleteWorkspace: boolean;
  onAtTriggerActivate: () => void;
  onOpenPreview: (filePath: string) => void;
  onOpenTableView: (filePath: string) => void;
  onSendSelectionToComposer?: (payload: { filePath: string; selectedText: string }) => void;
  agenticFocusToken: number;
  /** Sinks for file-tab copy and download commands; the dashboard strip owns the feedback slot. */
  fileMenuHandlers: {
    onCopied: (info: { truncated: boolean }) => void;
    onCopyError: (message: string) => void;
    onDownloadStart: () => void;
    onDownloadError: (message: string) => void;
  };
}

// fallow-ignore-next-line complexity
function areExplorerContentStaticPropsEqual(
  prev: ExplorerContentProps,
  next: ExplorerContentProps
): boolean {
  return (
    prev.activeWorkspace === next.activeWorkspace &&
    prev.autocompleteFiles === next.autocompleteFiles &&
    prev.hasAutocompleteWorkspace === next.hasAutocompleteWorkspace &&
    prev.onAtTriggerActivate === next.onAtTriggerActivate &&
    prev.onOpenPreview === next.onOpenPreview &&
    prev.onOpenTableView === next.onOpenTableView &&
    prev.onSendSelectionToComposer === next.onSendSelectionToComposer &&
    prev.agenticFocusToken === next.agenticFocusToken &&
    prev.fileMenuHandlers === next.fileMenuHandlers
  );
}

// fallow-ignore-next-line complexity
function areExplorerContentPropsEqual(
  prev: ExplorerContentProps,
  next: ExplorerContentProps
): boolean {
  if (!areExplorerContentStaticPropsEqual(prev, next)) return false;
  if (prev.fileTabs === next.fileTabs) return true;

  const prevTabs = prev.fileTabs;
  const nextTabs = next.fileTabs;
  return (
    prevTabs.tabs === nextTabs.tabs &&
    prevTabs.activeTabKey === nextTabs.activeTabKey &&
    prevTabs.editorSplit === nextTabs.editorSplit &&
    prevTabs.editorSplitLayoutEpoch === nextTabs.editorSplitLayoutEpoch &&
    prevTabs.expandedTabPath === nextTabs.expandedTabPath &&
    prevTabs.expandedPane === nextTabs.expandedPane
  );
}

// fallow-ignore-next-line complexity unused-export
export const ExplorerContent = memo(function ExplorerContent({
  fileTabs,
  activeWorkspace,
  autocompleteFiles,
  hasAutocompleteWorkspace,
  onAtTriggerActivate,
  onOpenPreview,
  onOpenTableView,
  onSendSelectionToComposer,
  agenticFocusToken,
  fileMenuHandlers,
}: ExplorerContentProps) {
  const machineId = activeWorkspace?.machineId ?? '';
  const workingDir = activeWorkspace?.workingDir ?? '';
  const { openFileOnRemote } = useOpenFileOnRemote(machineId, workingDir);
  const {
    feedback: openOnRemoteFeedback,
    show: showOpenOnRemoteFeedback,
    error: showOpenOnRemoteError,
    clear: clearOpenOnRemoteFeedback,
  } = useFeedback();

  const handleOpenFileOnRemote = useCallback(
    (filePath: string, selection?: string) => {
      clearOpenOnRemoteFeedback();
      void openFileOnRemote(filePath, selection).then((outcome) => {
        if (outcome.status === 'error') showOpenOnRemoteError(outcome.message);
        else if (outcome.status === 'syncing') showOpenOnRemoteFeedback('info', outcome.message);
      });
    },
    [openFileOnRemote, clearOpenOnRemoteFeedback, showOpenOnRemoteError, showOpenOnRemoteFeedback]
  );

  const activeTab = fileTabs.tabs.find((t) => editorTabKey(t) === fileTabs.activeTabKey) ?? null;
  const activeFilePath = activeTab?.kind === 'file' ? activeTab.filePath : fileTabs.activeTabKey;
  const showTabBar = fileTabs.tabs.length > 0;

  const hasEditorSplit =
    !!fileTabs.editorSplit?.enabled && (fileTabs.editorSplit.secondaryTabKeys.length ?? 0) > 0;
  const secondaryTabKeys = fileTabs.editorSplit?.secondaryTabKeys ?? EMPTY_SECONDARY_TAB_KEYS;
  const hasSplit = hasEditorSplit && secondaryTabKeys.some(isViewTabKey);
  const editorExpanded = isEditorExpanded(
    hasSplit,
    fileTabs.expandedTabPath,
    fileTabs.expandedPane,
    activeFilePath
  );
  const previewExpanded = isPreviewExpanded(
    hasSplit,
    fileTabs.expandedTabPath,
    fileTabs.expandedPane,
    activeFilePath
  );
  const editorSplitDefaultLayout: [number, number] = editorExpanded
    ? [90, 10]
    : previewExpanded
      ? [10, 90]
      : [50, 50];
  const editorSplitLayoutKey = `${fileTabs.editorSplitLayoutEpoch}-${editorExpanded ? 'editor' : previewExpanded ? 'preview' : 'even'}`;

  const activeAgenticQueryId = activeTab?.kind === 'agentic-query' ? activeTab.queryId : null;

  const handleAgenticMetaChange = useCallback(
    ({ title, mode }: { title: string; mode: AgenticQueryMode }) => {
      if (!activeAgenticQueryId) return;
      fileTabs.openAgenticQueryTab(activeAgenticQueryId, mode, title);
    },
    [activeAgenticQueryId, fileTabs]
  );

  const handleAgenticUnavailable = useCallback(
    (queryId: string) => {
      fileTabs.closeAgenticQueryTab(queryId);
    },
    [fileTabs]
  );

  const secondaryTabKeySet = useMemo(() => new Set(secondaryTabKeys), [secondaryTabKeys]);
  const secondaryTabs = useMemo(
    () =>
      hasEditorSplit ? fileTabs.tabs.filter((t) => secondaryTabKeys.includes(editorTabKey(t))) : [],
    [hasEditorSplit, fileTabs.tabs, secondaryTabKeys]
  );
  const primaryTabs = useMemo(
    () =>
      hasEditorSplit
        ? fileTabs.tabs.filter((t) => !secondaryTabKeySet.has(editorTabKey(t)))
        : fileTabs.tabs,
    [hasEditorSplit, fileTabs.tabs, secondaryTabKeySet]
  );

  const activeSecondaryTabKey = fileTabs.editorSplit?.activeSecondaryTabKey ?? null;
  const activeSecondaryTab =
    secondaryTabs.find((t) => editorTabKey(t) === activeSecondaryTabKey) ?? null;
  const activePrimaryTab =
    hasEditorSplit && activeTab && secondaryTabKeySet.has(editorTabKey(activeTab))
      ? (primaryTabs[0] ?? null)
      : activeTab;

  const fileTabBar = showTabBar ? (
    <FileTabBar
      tabs={fileTabs.tabs}
      activeTabKey={fileTabs.activeTabKey}
      machineId={activeWorkspace?.machineId ?? null}
      workingDir={activeWorkspace?.workingDir ?? null}
      onActivate={fileTabs.setActiveTab}
      onClose={fileTabs.closeTab}
      onCloseOthers={fileTabs.closeOtherTabs}
      onPin={fileTabs.pinTab}
      onToggleExpanded={fileTabs.toggleExpanded}
      onOpenFileOnRemote={handleOpenFileOnRemote}
      enableDragSplit
      {...fileMenuHandlers}
    />
  ) : null;

  const editorTabContentProps = {
    workspaceId: activeWorkspace?.workspaceId ?? '',
    machineId,
    workingDir,
    autocompleteFiles,
    hasAutocompleteWorkspace,
    onAtTriggerActivate,
    agenticFocusToken,
    onAgenticMetaChange: handleAgenticMetaChange,
    onAgenticUnavailable: handleAgenticUnavailable,
    onOpenPreview,
    onOpenTableView,
    onSendSelectionToComposer,
    onOpenSelectionOnRemote: handleOpenFileOnRemote,
  };

  const hasMachineAndDir = activeWorkspace?.machineId && activeWorkspace?.workingDir;
  const showContentArea = activeTab && hasMachineAndDir;

  return (
    <>
      {showTabBar && !hasEditorSplit && fileTabBar}

      {openOnRemoteFeedback ? (
        <div className="shrink-0 border-b border-chatroom-border-strong">
          <InlineFeedback
            feedback={openOnRemoteFeedback}
            onDismiss={clearOpenOnRemoteFeedback}
            data-testid="explorer-tab-open-on-remote-feedback"
            className="mx-2 my-1.5"
          />
        </div>
      ) : null}

      {showContentArea ? (
        <div className="flex-1 flex min-h-0 overflow-hidden [contain:layout]">
          <EditorSplitDropOverlay onSplitDrop={fileTabs.handleEditorSplitDrop}>
            {hasEditorSplit ? (
              <EditorSplitLayout
                key={editorSplitLayoutKey}
                defaultLayout={editorSplitDefaultLayout}
                primary={
                  <div className="flex flex-col h-full min-h-0 overflow-hidden">
                    <FileTabBar
                      tabs={primaryTabs}
                      activeTabKey={fileTabs.activeTabKey}
                      machineId={activeWorkspace?.machineId ?? null}
                      workingDir={activeWorkspace?.workingDir ?? null}
                      onActivate={fileTabs.setActiveTab}
                      onClose={fileTabs.closeTab}
                      onCloseOthers={fileTabs.closeOtherTabs}
                      onPin={fileTabs.pinTab}
                      onToggleExpanded={fileTabs.toggleExpanded}
                      onOpenFileOnRemote={handleOpenFileOnRemote}
                      enableDragSplit
                      {...fileMenuHandlers}
                    />
                    {activePrimaryTab ? (
                      <ExplorerEditorTabContent tab={activePrimaryTab} {...editorTabContentProps} />
                    ) : null}
                  </div>
                }
                secondary={
                  activeSecondaryTab ? (
                    <div className="flex flex-col h-full min-h-0 overflow-hidden">
                      <ExplorerEditorTabContent
                        tab={activeSecondaryTab}
                        {...editorTabContentProps}
                      />
                    </div>
                  ) : null
                }
                secondaryTabBar={
                  secondaryTabs.length > 0 ? (
                    <FileTabBar
                      tabs={secondaryTabs}
                      activeTabKey={activeSecondaryTabKey}
                      machineId={activeWorkspace?.machineId ?? null}
                      workingDir={activeWorkspace?.workingDir ?? null}
                      onActivate={fileTabs.setActiveSecondaryTab}
                      onClose={fileTabs.closeTab}
                      onCloseOthers={fileTabs.closeOtherTabs}
                      onPin={fileTabs.pinTab}
                      onTogglePreviewExpanded={fileTabs.togglePreviewExpanded}
                      onOpenFileOnRemote={handleOpenFileOnRemote}
                      enableDragSplit
                      {...fileMenuHandlers}
                    />
                  ) : null
                }
              />
            ) : activeTab ? (
              <ExplorerEditorTabContent tab={activeTab} {...editorTabContentProps} />
            ) : null}
          </EditorSplitDropOverlay>
        </div>
      ) : (
        /* Empty state — no files open in explorer view */
        <div className="flex-1 flex items-center justify-center text-chatroom-text-muted text-sm">
          <div className="text-center">
            <Files size={32} className="mx-auto mb-2 opacity-40" />
            <p>No files open</p>
            <p className="text-xs mt-1">
              Select a file from the explorer to view it, or press Cmd+Shift+F to search
            </p>
          </div>
        </div>
      )}
    </>
  );
}, areExplorerContentPropsEqual);

interface ModalState {
  isOpen: boolean;
  role: string;
}

interface Chatroom {
  _id: string;
  status: PersistedChatroomStatus;
  name?: string;
  type?: ChatroomType;
}

// Hook to check if screen is small (< 768px)
// Returns undefined during SSR/hydration to prevent layout flickering
function useIsSmallScreen(): boolean | undefined {
  const [mounted, setMounted] = useState(false);
  const [isSmall, setIsSmall] = useState(false);

  useEffect(() => {
    // Mark as mounted and check initial screen size
    setMounted(true);
    const checkSize = () => setIsSmall(window.innerWidth < 768);
    checkSize();

    // Listen for resize events
    window.addEventListener('resize', checkSize);
    return () => window.removeEventListener('resize', checkSize);
  }, []);

  // Return undefined during SSR/hydration to trigger loading state
  return mounted ? isSmall : undefined;
}

export function ChatroomDashboard(props: ChatroomDashboardProps) {
  return (
    <ChatroomWorkspaceProvider chatroomId={props.chatroomId as Id<'chatroom_rooms'>}>
      <ChatroomDashboardContent {...props} />
    </ChatroomWorkspaceProvider>
  );
}

function ChatroomDashboardContent({
  chatroomId,
  onBack,
  focusModeEnabled = false,
  onSetFocusModeEnabled,
}: ChatroomDashboardProps) {
  const { teams, defaultTeamId } = useTeamConfigs();
  const router = useRouter();

  // ─── Centralised per-chatroom lifecycle (persistence + ephemeral state) ───
  const chatroomLifecycle = useChatroomLifecycle(chatroomId as Id<'chatroom_rooms'>);
  const {
    fileTabs,
    activityView: persistedActivityView,
    setActivityView,
    activeWorkspace,
    workspaces: chatroomWorkspaces,
    workspaceLoading,
    explorerSplitViewEnabled,
    setExplorerSplitViewEnabled,
    explorerSyncEnabled,
    setExplorerSyncEnabled,
  } = chatroomLifecycle;

  const activeView = persistedActivityView;

  const [explorerSplitSizes, setExplorerSplitSizes] = useExplorerSplitPanelSizes(
    chatroomId as Id<'chatroom_rooms'>
  );
  const handleExplorerSplitLayoutChanged = useCallback(
    (layout: { [id: string]: number }) => {
      const next: [number, number] = [
        layout['explorer-split-left'] ?? explorerSplitSizes[0],
        layout['explorer-split-right'] ?? explorerSplitSizes[1],
      ];
      if (isValidTwoPaneLayout(next)) setExplorerSplitSizes(next);
    },
    [explorerSplitSizes, setExplorerSplitSizes]
  );

  const [modalState, setModalState] = useState<ModalState>({
    isOpen: false,
    role: '',
  });

  // Agent settings modal state
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab | undefined>(undefined);

  // Terminal output panel state
  const [terminalOpen, setTerminalOpen] = useState(false);

  // Processes panel state — pre-selected command for deep-linking from palette
  const [processesInitialCommand, setProcessesInitialCommand] = useState<string | null>(null);

  // Setup checklist modal state - opened once after the migration offer settles
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [setupAutoOpenApplied, setSetupAutoOpenApplied] = useState(false);
  const setupAutoOpenAppliedRef = useRef(false);

  // Saved Command modal state
  const [savedCommandModalOpen, setSavedCommandModalOpen] = useState(false);
  const [savedCommandEditTarget, setSavedCommandEditTarget] = useState<
    SavedCommandEditTarget | undefined
  >(undefined);
  const [savedCommandCreateScope, setSavedCommandCreateScope] =
    useState<SavedCommandScope>('chatroom');

  const handleOpenSavedCommandModal = useCallback(
    (target?: SavedCommandEditTarget, defaultScope: SavedCommandScope = 'chatroom') => {
      setSavedCommandEditTarget(target);
      setSavedCommandCreateScope(defaultScope);
      setSavedCommandModalOpen(true);
    },
    []
  );
  const handleCloseSavedCommandModal = useCallback(() => {
    setSavedCommandModalOpen(false);
    setSavedCommandEditTarget(undefined);
  }, []);

  const handleEditSavedCommand = useCallback(
    (cmd: SavedCommand) => handleOpenSavedCommandModal(cmd),
    [handleOpenSavedCommandModal]
  );

  // Sidebar visibility state - persisted per chatroom; forced hidden on small screens
  const isSmallScreen = useIsSmallScreen();
  // The listing sidebar breakpoint (lg, 1024px). The title menu entry and the sheet use it.
  const isDesktopViewport = useIsDesktop();
  // Read the one eligibility rule only below 1024px, where the mobile entry exists.
  const newEphemeralEligibility: EphemeralEligibility | undefined = useSessionQuery(
    api.chatrooms.getEphemeralEligibility,
    !isDesktopViewport ? { parentChatroomId: chatroomId as Id<'chatroom_rooms'> } : 'skip'
  );
  const newEphemeralEntry = useMemo(
    () => newEphemeralEntryState({ isDesktopViewport, eligibility: newEphemeralEligibility }),
    [isDesktopViewport, newEphemeralEligibility]
  );
  const [ephemeralSheetOpen, setEphemeralSheetOpen] = useState(false);
  const handleViewEphemeralChatrooms = useCallback(() => setEphemeralSheetOpen(true), []);
  // `PrivacyModeProvider` in the `/app` layout owns one persisted value for every branch-name surface.
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  const { chatrooms: listedChatrooms, ephemeralChildren } = useChatroomListing();
  // The keyboard lift belongs to the layout, not the bar: reserving the inset here keeps the
  // composer and the bottom bar in flow, so the bar can never be painted over the composer.
  const isMobileBottomBar = !useIsDesktop(WORKSPACE_BOTTOM_BAR_MOBILE_BREAKPOINT_PX);
  const keyboardLiftPx = useWorkspaceBottomBarKeyboardLiftPx(isMobileBottomBar);
  const { visible: sidebarVisible, setVisible: setSidebarVisible } =
    useAgentSidebarOpen(isSmallScreen);

  // Explorer sidebar sub-state: visible (sidebar+preview) or hidden (preview-only)
  const [explorerSidebarVisible, setExplorerSidebarVisible] = useExplorerSidebarVisible(
    chatroomId as Id<'chatroom_rooms'>
  );
  const [explorerSidebarWidth, setExplorerSidebarWidth] = useExplorerSidebarWidth(
    chatroomId as Id<'chatroom_rooms'>
  );
  const fileExplorerPanelRef = useRef<FileExplorerPanelHandle>(null);
  const [agenticFocusToken, setAgenticFocusToken] = useState(0);
  const requestAgenticFocus = useCallback(() => setAgenticFocusToken((n) => n + 1), []);

  const ensureExplorerForAgentic = useCallback(() => {
    setActivityView('explorer');
    setExplorerSidebarVisible(true);
    fileExplorerPanelRef.current?.refresh();
  }, []);

  const { openTab } = useAgenticQueryTabOpener(
    activeWorkspace?.workspaceId ?? undefined,
    fileTabs,
    { onFocusRequest: requestAgenticFocus, onBeforeOpen: ensureExplorerForAgentic }
  );

  const handleOpenAgenticQuery = useCallback(() => {
    void openTab();
  }, [openTab]);

  useAgenticSearchShortcut({ onOpen: handleOpenAgenticQuery });
  useExplorerTabCloseShortcut({
    enabled: activeView === 'explorer',
    activeTabKey: fileTabs.activeTabKey,
    onCloseTab: fileTabs.closeTab,
  });

  const { openDialog, closeDialog } = useCommandDialogActions();

  const paletteRunsActive = useSyncExternalStore(
    subscribeCommandPaletteRunsActive,
    getCommandPaletteRunsActive,
    () => false
  );

  // Handle ActivityBar view changes with toggle sub-state support
  const focusSendFormRef = useRef<(() => void) | null>(null);
  const conversationNavigationRef = useRef<ConversationNavigationActions | null>(null);

  const handleRegisterSendFormFocus = useCallback((fn: () => void) => {
    focusSendFormRef.current = fn;
  }, []);

  const handleRequestComposerFocus = useCallback(() => {
    setTimeout(() => focusSendFormRef.current?.(), 0);
  }, []);

  useEffect(() => {
    return subscribeCommandDialogAnyClose(() => {
      if (isMessagesComposerVisible({ activeView, explorerSplitViewEnabled })) {
        setTimeout(() => {
          // A command dialog that is opening must keep its own focus.
          if (getActiveContextManagedDialog() !== null || getCommandPaletteOpen()) return;
          focusSendFormRef.current?.();
        }, 0);
      }
    });
  }, [activeView, explorerSplitViewEnabled]);

  const handleRegisterConversationNavigation = useCallback(
    (actions: ConversationNavigationActions) => {
      conversationNavigationRef.current = actions;
    },
    []
  );

  const handleConversationMessageSent = useCallback(() => {
    conversationNavigationRef.current?.goToLatestPageAfterSend();
  }, []);

  const {
    feedback: dashboardFeedback,
    showCopyError: showDashboardCopyError,
    showError: showDashboardDownloadError,
    copySucceeded: dashboardCopySucceeded,
    clear: clearDashboardFeedback,
    report: reportDashboardFeedback,
  } = useCopyOwnedFeedback();

  const handleExplorerSelectionToComposer = useCallback(
    ({ filePath, selectedText }: { filePath: string; selectedText: string }) => {
      // This handler always opens the explorer split view below, so the notice is decided
      // from the post-open layout.
      const notice = getSelectionPrefillNotice({ activeView, explorerSplitViewEnabled: true });
      reportDashboardFeedback(null);
      if (!explorerSplitViewEnabled) {
        setExplorerSplitViewEnabled(true);
      }

      dispatchComposerPrefill({
        target: 'messages',
        fileSource: filePath,
        selectedContent: selectedText,
      });
      if (notice) reportDashboardFeedback({ tone: 'info', message: notice });
    },
    [activeView, explorerSplitViewEnabled, setExplorerSplitViewEnabled, reportDashboardFeedback]
  );

  const handleActivityViewChange = useCallback(
    (view: ActivityView) => {
      if (view === activeView) {
        // Already on this view — toggle sub-state
        if (view === 'explorer') {
          setExplorerSidebarVisible(!explorerSidebarVisible);
        }
      } else {
        // Switch to different view
        setActivityView(view);
        // Focus message input when switching to messages
        if (view === 'messages') {
          setTimeout(() => focusSendFormRef.current?.(), 0);
        }
      }
    },
    [activeView, explorerSidebarVisible, setExplorerSidebarVisible, setActivityView]
  );

  // File select handler: single click = preview, double click = pin
  const handleFileSelect = useCallback(
    (filePath: string) => {
      fileTabs.openPreview(filePath);
      if (isMarkdownFile(filePath) && fileTabs.tabs.some((t) => t.kind === 'preview')) {
        fileTabs.navigateActivePreview(filePath);
      }
    },
    [fileTabs.openPreview, fileTabs.navigateActivePreview, fileTabs.tabs]
  );

  const handleFileDoubleClick = useCallback(
    (filePath: string) => {
      fileTabs.pinTab(filePath);
      if (isMarkdownFile(filePath)) {
        fileTabs.openRight(filePath, 'preview');
      }
    },
    [fileTabs.pinTab, fileTabs.openRight]
  );

  // Track the path to reveal in the file tree
  const [revealPath, setRevealPath] = useState<string | null>(null);
  const [pendingFileHighlight, setPendingFileHighlight] = useState<FileLocation | null>(null);

  // Right pane handlers
  const handleOpenPreview = useCallback(
    (filePath: string) => {
      fileTabs.openRight(filePath, 'preview');
    },
    [fileTabs.openRight]
  );

  const handleOpenTableView = useCallback(
    (filePath: string) => {
      fileTabs.openRight(filePath, 'table');
    },
    [fileTabs.openRight]
  );

  // Force-hide sidebars on small screens; preserve stored desktop preference when expanding
  useEffect(() => {
    if (isSmallScreen) {
      setSidebarVisible(false);
      setExplorerSidebarVisible(false);
    }
  }, [isSmallScreen, setSidebarVisible, setExplorerSidebarVisible]);

  // Lock body scroll when sidebar overlay is visible on mobile
  useEffect(() => {
    if (sidebarVisible && isSmallScreen) {
      // Store original styles
      const originalOverflow = document.body.style.overflow;
      const originalPosition = document.body.style.position;
      const originalTop = document.body.style.top;
      const originalWidth = document.body.style.width;
      const scrollY = window.scrollY;

      // Lock body scroll
      document.body.style.overflow = 'hidden';
      document.body.style.position = 'fixed';
      document.body.style.top = `-${scrollY}px`;
      document.body.style.width = '100%';

      return () => {
        // Restore original styles
        document.body.style.overflow = originalOverflow;
        document.body.style.position = originalPosition;
        document.body.style.top = originalTop;
        document.body.style.width = originalWidth;
        // Restore scroll position
        window.scrollTo(0, scrollY);
      };
    }
  }, [sidebarVisible, isSmallScreen]);

  const toggleSidebar = useCallback(() => {
    setSidebarVisible(!sidebarVisible);
  }, [sidebarVisible, setSidebarVisible]);

  const agentsFocusSnapshotRef = useRef<boolean | null>(null);
  const focusModeActive = isFocusModeActive(focusModeEnabled);

  const handleEnableFocusMode = useCallback(() => {
    agentsFocusSnapshotRef.current = sidebarVisible;
    onSetFocusModeEnabled?.(true);
    setSidebarVisible(false);
  }, [sidebarVisible, onSetFocusModeEnabled, setSidebarVisible]);

  const handleDisableFocusMode = useCallback(() => {
    onSetFocusModeEnabled?.(false);
    setSidebarVisible(agentsFocusSnapshotRef.current ?? (isSmallScreen ? false : true));
    agentsFocusSnapshotRef.current = null;
  }, [onSetFocusModeEnabled, setSidebarVisible, isSmallScreen]);

  const handleShowAgentsSidebar = useCallback(() => {
    setSidebarVisible(true);
  }, [setSidebarVisible]);

  const handleOpenProfile = useCallback(() => {
    router.push('/app/profile');
  }, [router]);

  // Header portal integration
  const { setContent: setHeaderContent, clearContent: clearHeaderContent } = useSetHeaderPortal();

  const chatroom = useSessionQuery(api.chatrooms.get, {
    chatroomId: chatroomId as Id<'chatroom_rooms'>,
  }) as Chatroom | null | undefined;

  // A child cannot be a parent, so the title menu and the sheet exist only on a main
  // chatroom below the 1024px listing breakpoint.
  const showEphemeralListing = showEphemeralListingEntry({
    isDesktopViewport,
    chatroomType: chatroom?.type,
  });

  // Close the sheet when its entry stops being offered, so a viewport change or a
  // move to a child cannot leave it open without a tap.
  useEffect(() => {
    if (!showEphemeralListing) setEphemeralSheetOpen(false);
  }, [showEphemeralListing]);

  // Saved commands query
  const savedCommandsData = useSessionQuery(api.savedCommands.listSavedCommands, {
    chatroomId: chatroomId as Id<'chatroom_rooms'>,
  });

  // Send message mutation (used to execute saved commands)
  const deleteSavedCommandMutation = useSessionMutation(api.savedCommands.deleteSavedCommand);
  const requestGitRefreshMutation = useSessionMutation(api.machines.requestGitRefresh);

  useHandoffGitRefresh(
    chatroomId,
    chatroomWorkspaces,
    requestGitRefreshMutation,
    REFRESH_COOLDOWN_MS
  );

  const handleConfirmedDelete = useDashboardSavedCommandDelete({
    deleteSavedCommand: deleteSavedCommandMutation,
    report: reportDashboardFeedback,
  });

  const { armedKey: confirmingDeleteCommandId, request: deleteRequest } = useTwoTapConfirm<string>(
    handleConfirmedDelete,
    3000
  );

  const handleDeleteSavedCommand = useCallback(
    (commandId: string, _name: string) => deleteRequest(commandId),
    [deleteRequest]
  );

  const handleExecuteSavedCommand = useCallback(
    (cmd: SavedCommand) => {
      switch (cmd.type) {
        case 'prompt':
          reportDashboardFeedback(null);
          setActivityView('messages');
          dispatchComposerTextPrefill(cmd.prompt);
          setTimeout(() => focusSendFormRef.current?.(), 0);
          break;
        default:
          exhaustive(cmd.type);
      }
    },
    [reportDashboardFeedback, setActivityView]
  );

  const savedCommands: SavedCommand[] = useMemo(
    () =>
      (savedCommandsData ?? []).map((cmd) => ({
        _id: cmd._id,
        type: cmd.type,
        scope: cmd.scope,
        name: cmd.name,
        prompt: cmd.prompt,
      })),
    [savedCommandsData]
  );

  const existingNamesByScope = useMemo(
    () => ({
      chatroom: savedCommands.filter((c) => c.scope === 'chatroom').map((c) => c.name),
      user: savedCommands.filter((c) => c.scope === 'user').map((c) => c.name),
    }),
    [savedCommands]
  );

  // Guarded team switch, shared by the picker and Settings → Team. The picker closes
  // before the request; this hook owns busy, confirmation, conflict and the notice.
  const teamSwitch = useChatroomTeamSwitch({ chatroomId });
  const trioMigration = useTrioMigrationPrompt({ chatroomId });
  const teamTriggerRef = useRef<HTMLButtonElement>(null);
  const [agentActionFeedback, setAgentActionFeedback] = useState<Feedback | null>(null);

  const showAgentAction = useCallback<ReportFeedback>((draft) => {
    setAgentActionFeedback(draft ? { id: Date.now(), ...draft } : null);
  }, []);

  // A completed switch replaces whatever the panel slot was showing.
  useEffect(() => {
    if (teamSwitch.feedback) showAgentAction(teamSwitch.feedback);
  }, [teamSwitch.feedback, showAgentAction]);

  // The post-move notice uses the same agent panel slot once the offer settles.
  useEffect(() => {
    if (!trioMigration.moveNotice) return;
    showAgentAction(trioMigration.moveNotice);
    trioMigration.clearMoveNotice();
  }, [trioMigration.moveNotice, trioMigration.clearMoveNotice, showAgentAction]);

  // Mark chatroom as read mutation (for unread indicators)
  const markAsRead = useSessionMutation(api.chatrooms.markAsRead);

  // Mark chatroom as read when it loads (and periodically while viewing)
  useEffect(() => {
    if (!chatroom) return;

    const mark = () => {
      if (document.hidden) return;
      markAsRead({ chatroomId: chatroomId as Id<'chatroom_rooms'> }).catch(() => {
        // Silently ignore - non-critical
      });
    };

    mark();

    // Refresh cursor periodically while the tab is focused (60s — backend skips if fresh)
    const interval = setInterval(mark, 60_000);

    const onVisibilityChange = () => {
      if (!document.hidden) mark();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [chatroom, chatroomId, markAsRead]);

  // Agent panel data (for Start All Remote Agents command)
  const agentPanelData = useAgentPanelData();
  const lifecycle = agentPanelData.lifecycle;

  // Per-role "last used" config derived from the persisted teamAgentConfigs
  // (the single source of truth, replacing the removed agentPreference store).
  const roleConfigMap = useMemo(
    () => getLatestAgentConfigByRole(agentPanelData.machineConfigs),
    [agentPanelData.machineConfigs]
  );

  const agentViewsByRole = useMemo(() => {
    const map = new Map<string, (typeof agentPanelData.agents)[number]>();
    for (const agent of agentPanelData.agents) map.set(agent.role.toLowerCase(), agent);
    return map;
  }, [agentPanelData.agents]);

  // Current team comes exclusively from the active team assignment.
  const teamRoles = agentPanelData.team.teamRoles;
  const teamName = agentPanelData.team.teamName;
  const currentTeamSummary = useMemo<CurrentTeamSummary>(
    () => ({
      id: agentPanelData.team.teamId ?? null,
      name: agentPanelData.team.teamName ?? null,
      entryPoint: agentPanelData.team.entryPoint ?? null,
      roles: teamRoles,
    }),
    [
      agentPanelData.team.teamId,
      agentPanelData.team.teamName,
      agentPanelData.team.entryPoint,
      teamRoles,
    ]
  );

  const participants = useMemo(() => lifecycle?.participants ?? [], [lifecycle?.participants]);

  // Check if all team members have joined (memoized)
  const allMembersJoined = useMemo(() => {
    const rows = agentPanelData.statusReadModel ?? [];
    return teamRoles.every((role) =>
      rows.some((row) => row.role.toLowerCase() === role.toLowerCase() && row.lastSeenAt != null)
    );
  }, [teamRoles, agentPanelData.statusReadModel]);

  const { status: chatroomStatus } = useChatroomStatus(chatroomId);

  // File selector (Cmd+P)
  const fileSelector = useFileSelector({
    chatroomId,
    machineId: activeWorkspace?.machineId ?? null,
    workingDir: activeWorkspace?.workingDir ?? null,
  });

  const autocompleteVisible = useSyncExternalStore(
    subscribeFileTreeAutocompleteVisible,
    getFileTreeAutocompleteVisible,
    () => false
  );
  const fileTreeSyncEnabled = activeWorkspace?.fileTreeSyncEnabled ?? false;
  const fileTreeProducerActive = !!activeWorkspace && fileTreeSyncEnabled;
  useFileTreeWatchLease(
    activeWorkspace?.machineId,
    activeWorkspace?.workingDir,
    activeView === 'explorer' && fileTreeProducerActive
  );
  useFileTreeWatchLease(
    activeWorkspace?.machineId,
    activeWorkspace?.workingDir,
    autocompleteVisible && fileTreeProducerActive
  );

  // Store-backed autocomplete reads all cached workspace entries; only the active
  // workspace is hydrated while the autocomplete surface is visible.
  const { files: autocompleteFiles, refreshAll: refreshAutocompleteFiles } =
    useMultiWorkspaceFileSync(chatroomWorkspaces);
  useWorkspaceFileTree({
    machineId: activeWorkspace?.machineId ?? '',
    workingDir: activeWorkspace?.workingDir ?? '',
    enabled: autocompleteVisible && fileTreeProducerActive,
  });
  const handleAtTriggerActivate = useCallback(() => {
    refreshAutocompleteFiles();
  }, [refreshAutocompleteFiles]);
  const hasAutocompleteWorkspace = chatroomWorkspaces.some(
    (workspace) => workspace.machineId && workspace.workingDir
  );

  const {
    feedback: previewOpenOnRemoteFeedback,
    show: showPreviewOpenOnRemoteFeedback,
    error: showPreviewOpenOnRemoteError,
    clear: clearPreviewOpenOnRemote,
  } = useFeedback();

  const handleFilePreviewClose = useCallback(() => {
    clearPreviewOpenOnRemote();
    fileSelector.selectFile('');
  }, [clearPreviewOpenOnRemote, fileSelector]);

  const openFileLocationInExplorer = useCallback(
    (location: FileLocation) => {
      setPendingFileHighlight(pendingHighlightForLocation(location));
      fileTabs.pinTab(location.filePath);
      setActivityView('explorer');
      setExplorerSidebarVisible(true);
      setRevealPath(location.filePath);
    },
    [fileTabs.pinTab, setActivityView, setExplorerSidebarVisible]
  );

  const handleOpenInExplorer = useCallback(
    (filePath: string) => {
      openFileLocationInExplorer({ filePath });
    },
    [openFileLocationInExplorer]
  );

  const { openFileOnRemote: doOpenFileOnRemote } = useOpenFileOnRemote(
    activeWorkspace?.machineId ?? '',
    activeWorkspace?.workingDir ?? ''
  );

  const handleOpenFileOnRemote = useCallback(
    (filePath: string) => {
      clearPreviewOpenOnRemote();
      void doOpenFileOnRemote(filePath).then((outcome) => {
        if (outcome.status === 'error') showPreviewOpenOnRemoteError(outcome.message);
        else if (outcome.status === 'syncing')
          showPreviewOpenOnRemoteFeedback('info', outcome.message);
      });
    },
    [
      doOpenFileOnRemote,
      clearPreviewOpenOnRemote,
      showPreviewOpenOnRemoteError,
      showPreviewOpenOnRemoteFeedback,
    ]
  );

  // Handler for Cmd+P file selection — opens as pinned tab and reveals in tree
  const handleCmdPFileSelect = useCallback(
    (filePath: string) => {
      if (!filePath) return;
      // Close the file picker modal
      closeDialog();
      // If already in explorer view, open inline instead of preview modal
      if (activeView === 'explorer') {
        handleOpenInExplorer(filePath);
      } else {
        // Track in recent files and open preview dialog
        fileSelector.selectFile(filePath);
      }
    },
    [closeDialog, fileSelector, activeView, handleOpenInExplorer]
  );

  const handleWorkspaceFileLinkClick = useCallback(
    (location: FileLocation) => {
      if (!location.filePath) return;
      const target = resolveWorkspaceFileLinkOpenTarget(activeView, explorerSplitViewEnabled);
      if (target === 'explorer') {
        openFileLocationInExplorer(location);
        if (isMarkdownFile(location.filePath)) {
          if (fileTabs.tabs.some((t) => t.kind === 'preview')) {
            fileTabs.navigateActivePreview(location.filePath);
          } else {
            fileTabs.openRight(location.filePath, 'preview');
          }
        } else {
          fileTabs.openPreview(location.filePath);
        }
      } else {
        setPendingFileHighlight(pendingHighlightForLocation(location));
        fileSelector.selectFile(location.filePath);
      }
    },
    [activeView, explorerSplitViewEnabled, openFileLocationInExplorer, fileSelector, fileTabs]
  );

  // Command runner (for Cmd+Shift+P "Run Script" commands)
  const commandRunner = useCommandRunner({
    machineId: activeWorkspace?.machineId ?? null,
    workingDir: activeWorkspace?.workingDir ?? null,
    runsListEnabled: activeView === 'processes' || terminalOpen || paletteRunsActive,
  });

  // Single demand-driven output subscription for processes panel, terminal, and palette.
  const { activeRunOutput, palette: inlineCommand } = useCommandRunOutputV2(commandRunner, {
    panelOutputVisible: activeView === 'processes' || terminalOpen,
  });

  // ─── Command Palette (Cmd+Shift+P) ────────────────────────────────────────
  // Refs to hold imperative open callbacks registered by child components
  const openBacklogRef = useRef<(() => void) | null>(null);
  const openBacklogCreateRef = useRef<(() => void) | null>(null);
  const openPendingReviewRef = useRef<(() => void) | null>(null);

  const handleRegisterWorkQueueActions = useCallback(
    (actions: {
      openBacklog: () => void;
      openPendingReview: () => void;
      openBacklogCreate: () => void;
    }) => {
      openBacklogRef.current = actions.openBacklog;
      openBacklogCreateRef.current = actions.openBacklogCreate;
      openPendingReviewRef.current = actions.openPendingReview;
    },
    []
  );

  // Command palette open handlers — delegate to child refs
  const handleCmdOpenSettings = useCallback((tab: SettingsTab) => {
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  }, []);

  // Switch to Source Control activity view
  const handleSwitchToSourceControl = useCallback(() => {
    setActivityView('source-control');
  }, [setActivityView]);

  // Switch to Pull Requests activity view
  const handleSwitchToPullRequests = useCallback(() => {
    setActivityView('pull-requests');
  }, [setActivityView]);

  const handleCmdOpenBacklog = useCallback(() => {
    openBacklogRef.current?.();
  }, []);

  const handleCmdCreateBacklogItem = useCallback(() => {
    openBacklogCreateRef.current?.();
  }, []);

  const handleCmdOpenPendingReview = useCallback(() => {
    openPendingReviewRef.current?.();
  }, []);

  // ─── Workspace context for command palette actions ─────────────────────────
  const sendAction = useSendLocalAction();
  const canRevealFileOnMachine = Boolean(activeWorkspace?.machineId && activeWorkspace?.workingDir);
  const handleRevealFile = useCallback(
    (filePath: string) => {
      if (!activeWorkspace?.machineId || !activeWorkspace?.workingDir) return;
      void sendAction(activeWorkspace.machineId, 'reveal-in-finder', activeWorkspace.workingDir, {
        filePath,
      });
    },
    [activeWorkspace?.machineId, activeWorkspace?.workingDir, sendAction]
  );
  const handleRevealFileLocation = useCallback(
    (location: FileLocation) => handleRevealFile(location.filePath),
    [handleRevealFile]
  );
  const gitState = useWorkspaceGit(
    activeWorkspace?.machineId ?? '',
    activeWorkspace?.workingDir ?? ''
  );

  // Derive PR URL from git state
  const prUrl = useMemo(() => {
    if (gitState.status !== 'available') return null;
    const pr = gitState.openPullRequests?.[0];
    return pr?.url ?? null;
  }, [gitState]);

  // Derive GitHub repo URL from git remotes
  const gitHubRepoUrl = useMemo(() => {
    if (gitState.status !== 'available') return null;
    const origin = gitState.remotes.find((r) => r.name === 'origin');
    if (!origin) return null;
    return toRepoHttpsUrl(origin.url);
  }, [gitState]);

  // Action command callbacks — stable, conditionally nulled
  const handleOpenInVSCode = useCallback(() => {
    if (activeWorkspace?.machineId && activeWorkspace?.workingDir) {
      sendAction(activeWorkspace.machineId, 'open-vscode', activeWorkspace.workingDir);
    }
  }, [activeWorkspace?.machineId, activeWorkspace?.workingDir, sendAction]);

  const handleOpenInGitHubDesktop = useCallback(() => {
    if (activeWorkspace?.machineId && activeWorkspace?.workingDir) {
      sendAction(activeWorkspace.machineId, 'open-github-desktop', activeWorkspace.workingDir);
    }
  }, [activeWorkspace?.machineId, activeWorkspace?.workingDir, sendAction]);
  const handleOpenDaemonLogs = useCallback(() => {
    if (activeWorkspace?.machineId && activeWorkspace?.workingDir)
      sendAction(
        activeWorkspace.machineId,
        'open-daemon-logs' as Parameters<typeof sendAction>[1],
        activeWorkspace.workingDir
      );
  }, [activeWorkspace?.machineId, activeWorkspace?.workingDir, sendAction]);

  const handleManageAIGateway = useCallback(() => {
    if (activeWorkspace?.machineId && activeWorkspace?.workingDir) {
      sendAction(activeWorkspace.machineId, 'open-ai-gateway', activeWorkspace.workingDir);
    }
  }, [activeWorkspace?.machineId, activeWorkspace?.workingDir, sendAction]);

  const handleOpenPROnGitHub = useCallback(() => {
    if (prUrl) openExternalUrl(prUrl);
  }, [prUrl]);

  const handleViewGitHubPullRequests = useCallback(() => {
    if (gitHubRepoUrl) openExternalUrl(`${gitHubRepoUrl}/pulls/@me`);
  }, [gitHubRepoUrl]);

  const handleViewAllGitHubPullRequests = useCallback(() => {
    if (gitHubRepoUrl) openExternalUrl(`${gitHubRepoUrl}/pulls`);
  }, [gitHubRepoUrl]);

  const handleViewReviewRequestedGitHubPullRequests = useCallback(() => {
    if (gitHubRepoUrl) openExternalUrl(`${gitHubRepoUrl}/pulls/review-requested/@me`);
  }, [gitHubRepoUrl]);

  const handleViewGitHubRepository = useCallback(() => {
    if (gitHubRepoUrl) openExternalUrl(gitHubRepoUrl);
  }, [gitHubRepoUrl]);

  // ─── Multi-workspace command palette commands ──────────────────────────────
  const dashboardFileMenuHandlers = useMemo(
    () => ({
      onCopied: dashboardCopySucceeded,
      onCopyError: showDashboardCopyError,
      onDownloadStart: clearDashboardFeedback,
      onDownloadError: showDashboardDownloadError,
    }),
    [
      dashboardCopySucceeded,
      showDashboardCopyError,
      clearDashboardFeedback,
      showDashboardDownloadError,
    ]
  );

  const [workspaceCommands, setWorkspaceCommands] = useState<CommandItem[]>([]);
  const workspaceCommandCallbacks = useMemo(
    () => ({
      sendAction,
      openExternalUrl,
      onOpenGitPanel: handleSwitchToSourceControl,
      onCopied: dashboardCopySucceeded,
      onCopyError: showDashboardCopyError,
    }),
    [sendAction, handleSwitchToSourceControl, dashboardCopySucceeded, showDashboardCopyError]
  );

  // Start all remote agents. The command palette reports in the dashboard strip; the
  // agents-sidebar play control reports in the panel slot. See hooks/useStartAllRemoteAgents.ts.
  const startAll = useStartAllRemoteAgents({
    chatroomId,
    onSidebarFeedback: showAgentAction,
    onPaletteFeedback: reportDashboardFeedback,
  });

  // Stop-all and restart-all report through the dashboard strip. See hooks/useDashboardAgentBulkActions.ts.
  const isAnyRemoteAgentStarting = agentPanelData.agents.some(
    (a) => a.role.toLowerCase() !== 'user' && a.state === 'starting'
  );
  const {
    isRequestingStop,
    isRestartingAllAgents,
    stopAllRemoteAgents: handleStopAllRemoteAgents,
    restartAllRemoteAgents: handleRestartAllRemoteAgents,
  } = useDashboardAgentBulkActions({
    chatroomId,
    report: reportDashboardFeedback,
    isAnyRemoteAgentStarting,
  });
  const isStoppingAgents = isRequestingStop;

  // Per-role restart
  const restartableAgentRoles = useMemo(
    () => teamRoles.filter((role) => role !== 'user'),
    [teamRoles]
  );

  const [restartingAgentRole, setRestartingAgentRole] = useState<string | null>(null);

  const isAnyAgentRestartInProgress = isRestartingAllAgents || restartingAgentRole !== null;

  const hasRunningRemoteAgents = useMemo(
    () => chatroomStatus?.remoteAgentStatus === 'running',
    [chatroomStatus?.remoteAgentStatus]
  );

  const handleRestartRemoteAgent = useCallback(
    async (role: string) => {
      reportDashboardFeedback(null);
      if (
        !ensureRestartAgentRolesConfigured([role], roleConfigMap, () =>
          handleCmdOpenSettings('agents')
        )
      ) {
        return;
      }
      const chatroomIdTyped = chatroomId as Id<'chatroom_rooms'>;
      setRestartingAgentRole(role);
      try {
        await runAgentRestartBatch(
          [role],
          roleConfigMap,
          agentPanelData.machineConfigs,
          agentViewsByRole,
          chatroomIdTyped,
          agentPanelData.sendCommand,
          (failed) =>
            reportDashboardFeedback(
              failed.length > 0 ? { tone: 'error', message: `Failed to restart ${role}` } : null
            )
        );
      } catch {
        reportDashboardFeedback({ tone: 'error', message: `Failed to restart ${role}` });
      } finally {
        setRestartingAgentRole(null);
      }
    },
    [
      agentPanelData,
      agentViewsByRole,
      roleConfigMap,
      chatroomId,
      handleCmdOpenSettings,
      reportDashboardFeedback,
    ]
  );

  const sourceControlPanel = useMemo(
    () => (
      <SourceControlPanel
        machineId={activeWorkspace?.machineId ?? ''}
        workingDir={activeWorkspace?.workingDir ?? ''}
        chatroomId={chatroomId}
        onSendSelectionToComposer={handleExplorerSelectionToComposer}
      />
    ),
    [
      activeWorkspace?.machineId,
      activeWorkspace?.workingDir,
      chatroomId,
      handleExplorerSelectionToComposer,
    ]
  );

  // Build command palette commands
  const handleOpenChatroomSwitcher = useCallback(() => {
    openDialog('switcher');
  }, [openDialog]);

  const handleCreateNewChatroom = useCallback(() => {
    router.push('/app?create=true');
  }, [router]);

  const handleOpenNewEphemeralChatroomDialog = useCallback(() => {
    openDialog('new-ephemeral-chatroom');
  }, [openDialog]);

  const handleGoToMachines = useCallback(() => {
    router.push('/app/machines');
  }, [router]);

  const handleOpenFileSelector = useCallback(() => {
    openDialog('file-selector');
  }, [openDialog]);

  // Handler to run a command from the command palette
  const handleRunCommand = useCallback(
    (commandName: string, script: string) => {
      void commandRunner.runOrAttach(commandName, script);
      setTerminalOpen(true);
    },
    [commandRunner]
  );

  // Detach palette output when switching chatrooms (don't kill the process).
  const inlineCommandRef = useRef(inlineCommand);
  inlineCommandRef.current = inlineCommand;
  useEffect(() => {
    return () => {
      closeDialog();
      inlineCommandRef.current.detach();
    };
  }, [chatroomId, closeDialog]);

  // Handler to open Processes panel from command palette
  const handleOpenProcessesPanel = useCallback(() => {
    setProcessesInitialCommand(null);
    setActivityView('processes');
  }, []);

  // Handler to open Processes panel with a specific command pre-selected
  const handleOpenProcessesPanelWithCommand = useCallback((commandName: string) => {
    setProcessesInitialCommand(commandName);
    setActivityView('processes');
  }, []);

  // Handler to run a command from Process Manager (opens PM, not terminal)
  const handleRunFromProcessesPanel = useCallback(
    (commandName: string, script: string) => {
      commandRunner.runCommand(commandName, script);
    },
    [commandRunner]
  );

  const handleRefreshWorkspaceState = useDashboardWorkspaceRefresh({
    machineId: activeWorkspace?.machineId ?? undefined,
    workingDir: activeWorkspace?.workingDir ?? undefined,
    requestGitRefresh: requestGitRefreshMutation,
    report: reportDashboardFeedback,
    cooldownMs: REFRESH_COOLDOWN_MS,
  });

  const commands = useCommandPaletteCommands({
    onOpenSettings: handleCmdOpenSettings,
    onOpenBacklog: handleCmdOpenBacklog,
    onCreateBacklogItem: handleCmdCreateBacklogItem,
    onOpenPendingReview: handleCmdOpenPendingReview,
    onOpenChatroomSwitcher: handleOpenChatroomSwitcher,
    onCreateNewChatroom: handleCreateNewChatroom,
    currentChatroomId: chatroomId,
    onOpenNewEphemeralChatroomDialog: handleOpenNewEphemeralChatroomDialog,
    onGoToMachines: handleGoToMachines,
    onOpenFileSelector: handleOpenFileSelector,
    onOpenInVSCode: handleOpenInVSCode,
    onOpenInGitHubDesktop: handleOpenInGitHubDesktop,
    onOpenDaemonLogs: handleOpenDaemonLogs,
    onManageAIGateway: handleManageAIGateway,
    onOpenPROnGitHub: prUrl ? handleOpenPROnGitHub : null,
    onViewGitHubPullRequests: gitHubRepoUrl ? handleViewGitHubPullRequests : null,
    onViewAllGitHubPullRequests: gitHubRepoUrl ? handleViewAllGitHubPullRequests : null,
    onViewReviewRequestedGitHubPullRequests: gitHubRepoUrl
      ? handleViewReviewRequestedGitHubPullRequests
      : null,
    onViewGitHubRepository: gitHubRepoUrl ? handleViewGitHubRepository : null,
    onSwitchToSourceControl: activeWorkspace ? handleSwitchToSourceControl : null,
    onSwitchToPullRequests: activeWorkspace ? handleSwitchToPullRequests : null,
    runnableCommands: commandRunner.commands,
    onOpenProcessesPanelWithCommand: handleOpenProcessesPanelWithCommand,
    onRunCommand: handleRunCommand,
    onOpenProcessesPanel: handleOpenProcessesPanel,
    onShowExplorer: activeWorkspace
      ? () => {
          setActivityView('explorer');
          setExplorerSidebarVisible(true);
          fileExplorerPanelRef.current?.refresh();
        }
      : null,
    onOpenAgenticSearch: activeWorkspace ? handleOpenAgenticQuery : null,
    onShowMessages: () => setActivityView('messages'),
    onToggleChatSplitPanel:
      activeView === 'explorer'
        ? () => setExplorerSplitViewEnabled(!explorerSplitViewEnabled)
        : null,
    workspaceCommands,
    onStartAllRemoteAgents:
      startAll.isBusy || isAnyAgentRestartInProgress ? null : startAll.startAllFromPalette,
    onStopAllRemoteAgents:
      isStoppingAgents || isAnyAgentRestartInProgress ? null : handleStopAllRemoteAgents,
    onRestartAllRemoteAgents: isAnyAgentRestartInProgress ? null : handleRestartAllRemoteAgents,
    restartableAgentRoles: isAnyAgentRestartInProgress ? [] : restartableAgentRoles,
    onRestartRemoteAgent: isAnyAgentRestartInProgress ? null : handleRestartRemoteAgent,
    onCreateCommand: (defaultScope?: SavedCommandScope) =>
      handleOpenSavedCommandModal(undefined, defaultScope),
    savedCommands,
    onExecuteSavedCommand: handleExecuteSavedCommand,
    onEditSavedCommand: handleEditSavedCommand,
    onDeleteSavedCommand: handleDeleteSavedCommand,
    confirmingDeleteCommandId,
    onRefreshWorkspaceState: handleRefreshWorkspaceState,
  });

  // Memoize the team entry point
  const teamEntryPoint = useMemo(
    () => agentPanelData.team.entryPoint ?? teamRoles[0] ?? 'builder',
    [agentPanelData.team.entryPoint, teamRoles]
  );

  const handleCloseModal = useCallback(() => {
    setModalState({
      isOpen: false,
      role: '',
    });
  }, []);

  // Open settings modal
  const handleOpenSettings = useCallback(() => {
    setSettingsInitialTab(undefined);
    setSettingsModalOpen(true);
  }, []);

  // Open settings modal directly to agents tab
  const handleOpenAgents = useCallback(() => {
    setSettingsInitialTab('agents');
    setSettingsModalOpen(true);
  }, []);

  // Sticky role: never cleared on close, so the modal does not flash empty during the exit animation.
  const [agentConfigRole, setAgentConfigRole] = useState<string | null>(null);
  const [isAgentConfigOpen, setIsAgentConfigOpen] = useState(false);

  const handleOpenAgent = useCallback((role: string) => {
    setAgentConfigRole(role);
    setIsAgentConfigOpen(true);
  }, []);

  const handleCloseAgent = useCallback(() => setIsAgentConfigOpen(false), []);

  const handleAgentViewAll = useCallback(() => {
    setIsAgentConfigOpen(false);
    handleOpenAgents();
  }, [handleOpenAgents]);

  const handleCloseSettings = useCallback(() => {
    setSettingsModalOpen(false);
    setSettingsInitialTab(undefined);
  }, []);

  // Open/close setup modal
  const handleOpenSetup = useCallback(() => {
    setSetupModalOpen(true);
  }, []);

  const handleCloseSetup = useCallback(() => {
    setSetupModalOpen(false);
  }, []);

  // Rename mutation (for setup modal)
  const renameChatroom = useSessionMutation(api.chatrooms.rename);

  // Rename handler for setup modal
  const handleRenameChatroom = useCallback(
    async (newName: string) => {
      await renameChatroom({
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        name: newName.trim(),
      });
    },
    [renameChatroom, chatroomId]
  );

  // Show setup checklist only when the chatroom is brand new:
  // - No chat history (no user messages)
  // - Not all team members have joined yet
  // Once the chatroom has been used (hasHistory), never show setup again
  // The manual setup checklist applies to main chatrooms only, and waits while
  // the status reads that feed the gate are pending.
  const isEphemeralChatroom =
    chatroom != null && normalizeChatroomType(chatroom.type) === 'ephemeral';
  const canComplete = chatroom != null && !isChatroomCompleted(chatroom, chatroomStatus?.state);
  const isMainChatroom = chatroom != null && normalizeChatroomType(chatroom.type) === 'main';
  const isMainStatusLoading = isMainChatroom && agentPanelData.isStatusLoading;
  const isSetupMode =
    !isMainStatusLoading &&
    isMainSetupMode({
      chatroomType: chatroom?.type,
      allMembersJoined,
      hasHistory: lifecycle?.hasHistory,
    });

  // The migration prompt is the only auto-opened dialog on the first open of an eligible
  // room. The setup checklist opens once, after the offer settles as ineligible (D14).
  useEffect(() => {
    if (setupAutoOpenAppliedRef.current) return;
    if (isMainStatusLoading) return;
    if (trioMigration.offerStatus === 'pending') return;
    setupAutoOpenAppliedRef.current = true;
    setSetupAutoOpenApplied(true);
    if (
      shouldAutoOpenSetupChecklist({
        offerStatus: trioMigration.offerStatus,
        isSetupMode,
      })
    ) {
      setSetupModalOpen(true);
    }
  }, [trioMigration.offerStatus, isSetupMode, isMainStatusLoading]);

  // Publish the settled setup-gate decision for E2E helpers on the root element.
  const setupDecision = getSetupDecision({
    autoOpenApplied: setupAutoOpenApplied,
    isSetupMode,
    setupModalOpen,
  });

  // Derive display name. An ephemeral child reads the one child displayed-name rule
  // with no mask; main chatrooms keep today's name.
  const childRow = isEphemeralChatroom
    ? ephemeralChildren?.find((child) => child.chatroomId === chatroomId)
    : undefined;
  const parentRoom = childRow
    ? listedChatrooms?.find((room) => room._id === childRow.parentChatroomId)
    : undefined;
  const openName = resolveOpenChatroomDisplayName(
    isEphemeralChatroom
      ? {
          kind: 'ephemeral',
          ownName: chatroom?.name,
          childRow,
          parentDisplayName: parentRoom ? getChatroomDisplayName(parentRoom) : undefined,
        }
      : { kind: 'main', ownDisplayName: chatroom?.name || teamName || 'Chatroom' }
  );
  const displayName = openName.displayName;

  // Update browser tab title with chatroom name
  useEffect(() => {
    if (chatroom) {
      const previousTitle = document.title;
      document.title = `${displayName} | ${getAppTitle('Chatroom')}`;
      return () => {
        document.title = previousTitle;
      };
    }
  }, [chatroom, displayName]);

  // Inject chatroom controls into the app header
  useEffect(() => {
    // Only set header content when chatroom is loaded
    if (chatroom) {
      setHeaderContent({
        // Hide app title and user menu for immersive chatroom experience
        hideAppTitle: true,
        hideUserMenu: true,
        left: <ChatroomHeaderBackButton onBack={onBack} />,
        center: (
          <ChatroomHeaderCenter
            displayName={displayName}
            chatroomId={chatroomId}
            activityStatus={chatroomStatus?.activityStatus}
            isDesktop={isSmallScreen === false}
            onOpenSettings={handleOpenSettings}
            onSwitchChatrooms={handleOpenChatroomSwitcher}
            onOpenProfile={handleOpenProfile}
            focusModeActive={focusModeActive}
            onEnableFocusMode={handleEnableFocusMode}
            onDisableFocusMode={handleDisableFocusMode}
            onShowAgentsSidebar={handleShowAgentsSidebar}
            onViewEphemeralChatrooms={
              showEphemeralListing ? handleViewEphemeralChatrooms : undefined
            }
            onNewEphemeralChatroom={
              newEphemeralEntry.menuItemVisible ? handleOpenNewEphemeralChatroomDialog : undefined
            }
            newEphemeralDisabled={newEphemeralEntry.disabled}
            newEphemeralReason={newEphemeralEntry.reason}
            canComplete={canComplete}
            canEditName={!openName.composed}
            completeVariant={isEphemeralChatroom ? 'ephemeral-child' : 'chatroom'}
          />
        ),
        right: (
          <div className="flex gap-2 md:gap-3 items-center">
            {/* Setup Button - shown when setup modal is dismissed but still in setup mode */}
            {shouldShowSetupHeaderButton({
              offerStatus: trioMigration.offerStatus,
              isSetupMode,
              setupModalOpen,
            }) && <ChatroomHeaderSetupButton onClick={handleOpenSetup} />}
            <PrivacyModeToggle privacyModeActive={privacyModeActive} onToggle={togglePrivacyMode} />
            <NotificationSoundToggleButton />
            <ThemeToggleButton />
          </div>
        ),
      });
    }

    // Clear header content when component unmounts
    return () => {
      clearHeaderContent();
    };
  }, [
    chatroom,
    chatroomId,
    isSetupMode,
    trioMigration.offerStatus,
    onBack,
    focusModeEnabled,
    sidebarVisible,
    chatroomStatus,
    focusModeActive,
    setHeaderContent,
    clearHeaderContent,
    displayName,
    openName.composed,
    setupModalOpen,
    handleOpenSetup,
    handleOpenSettings,
    handleOpenChatroomSwitcher,
    handleOpenProfile,
    handleEnableFocusMode,
    handleDisableFocusMode,
    handleShowAgentsSidebar,
    isSmallScreen,
    showEphemeralListing,
    handleViewEphemeralChatrooms,
    newEphemeralEntry,
    handleOpenNewEphemeralChatroomDialog,
    activeWorkspace,
    canComplete,
    isEphemeralChatroom,
    privacyModeActive,
    togglePrivacyMode,
  ]);

  // Wait for all required data and hydration before rendering to prevent flickering.
  // A main chatroom also waits for its status reads so the setup gate settles first.
  if (
    chatroom === undefined ||
    isMainStatusLoading ||
    isSmallScreen === undefined ||
    workspaceLoading
  ) {
    return <ChatroomDashboardLoadingShell />;
  }

  if (chatroom === null) {
    return (
      <div className="chatroom-root flex flex-col items-center justify-center h-full bg-chatroom-bg-primary text-chatroom-status-error">
        <div className="text-5xl mb-4">
          <XCircle size={48} />
        </div>
        <div>Chatroom not found</div>
        <div className="mt-2 text-chatroom-text-muted">ID: {chatroomId}</div>
      </div>
    );
  }

  return (
    <AttachmentsProvider>
      <StartInNewSessionPreferenceProvider>
        <PromptsProvider
          chatroomId={chatroomId}
          teamId={agentPanelData.team.teamId}
          teamName={teamName ?? 'Team'}
          teamRoles={teamRoles}
          teamEntryPoint={teamEntryPoint}
          chatroomType={chatroom?.type}
        >
          <PendingFileHighlightProvider
            value={pendingFileHighlight}
            onChange={setPendingFileHighlight}
          >
            <WorkspaceFileLinkProvider
              onOpenFile={handleWorkspaceFileLinkClick}
              onRevealFile={canRevealFileOnMachine ? handleRevealFileLocation : undefined}
            >
              <>
                <div
                  className="chatroom-root flex flex-col h-full overflow-hidden bg-chatroom-bg-primary text-chatroom-text-primary font-sans"
                  style={getKeyboardInsetLayoutStyle(keyboardLiftPx)}
                  data-setup-decision={setupDecision}
                >
                  <div className="flex flex-1 overflow-hidden relative min-h-0">
                    {/* Activity Bar — VSCode-style icon sidebar (always render, even before workspace loads) */}
                    <ActivityBar activeView={activeView} onViewChange={handleActivityViewChange} />

                    {/* File Explorer Left Sidebar — shown in explorer view */}
                    {activeView === 'explorer' && activeWorkspace && explorerSidebarVisible && (
                      <div
                        className="relative shrink-0 border-r-2 border-chatroom-border-strong bg-chatroom-bg-surface overflow-hidden transition-all duration-200"
                        style={{ width: explorerSidebarWidth }}
                      >
                        <FileExplorerPanel
                          ref={fileExplorerPanelRef}
                          chatroomId={chatroomId}
                          machineId={activeWorkspace.machineId}
                          workingDir={activeWorkspace.workingDir}
                          fileTreeSyncEnabled={fileTreeSyncEnabled}
                          fileTabs={fileTabs}
                          onFileSelect={handleFileSelect}
                          onFileDoubleClick={handleFileDoubleClick}
                          revealPath={revealPath}
                          activeTabPath={fileTabs.activeTabPath}
                          explorerSyncEnabled={explorerSyncEnabled}
                          onToggleSync={setExplorerSyncEnabled}
                        />
                        <ExplorerSidebarResizeHandle
                          widthPx={explorerSidebarWidth}
                          onWidthChange={setExplorerSidebarWidth}
                        />
                      </div>
                    )}

                    {/* Main Content Area */}
                    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                      {isEphemeralChatroom && chatroom.status !== 'completed' && (
                        <EphemeralSetupHeader chatroomId={chatroomId as Id<'chatroom_rooms'>} />
                      )}
                      <InlineFeedback
                        feedback={dashboardFeedback}
                        onDismiss={clearDashboardFeedback}
                        data-testid="dashboard-feedback"
                        className="m-2 shrink-0"
                      />
                      {/* Content Toolbar — shown only for workspace views */}
                      {(activeView === 'explorer' || activeView === 'source-control') && (
                        <WorkspaceHeaderRow className="justify-between gap-2 px-2">
                          <div className="flex items-center gap-2">
                            <button
                              className="w-6 h-6 hidden md:flex items-center justify-center text-chatroom-text-muted hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover transition-colors cursor-pointer rounded-none"
                              onClick={() => setExplorerSplitViewEnabled(!explorerSplitViewEnabled)}
                              title={
                                explorerSplitViewEnabled
                                  ? 'Hide messages panel'
                                  : 'Show messages panel'
                              }
                            >
                              {explorerSplitViewEnabled ? (
                                <MessageSquareOff size={14} />
                              ) : (
                                <MessageSquare size={14} />
                              )}
                            </button>
                          </div>
                        </WorkspaceHeaderRow>
                      )}

                      {/* When in explorer or source-control with split view enabled, show workspace + messages */}
                      {(activeView === 'explorer' || activeView === 'source-control') &&
                      explorerSplitViewEnabled ? (
                        <ResizablePanelGroup
                          className="flex-1 min-h-0"
                          onLayoutChanged={handleExplorerSplitLayoutChanged}
                        >
                          <ResizablePanel
                            id="explorer-split-left"
                            defaultSize={explorerSplitSizes[0]}
                            minSize={30}
                            className="flex flex-col min-h-0 overflow-hidden border-r border-chatroom-border"
                          >
                            {activeView === 'explorer' ? (
                              <ExplorerContent
                                fileTabs={fileTabs}
                                activeWorkspace={activeWorkspace}
                                autocompleteFiles={autocompleteFiles}
                                hasAutocompleteWorkspace={hasAutocompleteWorkspace}
                                onAtTriggerActivate={handleAtTriggerActivate}
                                onOpenPreview={handleOpenPreview}
                                onOpenTableView={handleOpenTableView}
                                onSendSelectionToComposer={handleExplorerSelectionToComposer}
                                agenticFocusToken={agenticFocusToken}
                                fileMenuHandlers={dashboardFileMenuHandlers}
                              />
                            ) : (
                              sourceControlPanel
                            )}
                          </ResizablePanel>
                          <ResizableHandle />
                          <ResizablePanel
                            id="explorer-split-right"
                            defaultSize={explorerSplitSizes[1]}
                            minSize={25}
                            className="flex flex-col min-h-0 h-full overflow-hidden"
                          >
                            <RightSplitPanel
                              chatroomId={chatroomId as Id<'chatroom_rooms'>}
                              messagesPanelProps={{
                                onRegisterSendFormFocus: handleRegisterSendFormFocus,
                                onRegisterConversationNavigation:
                                  handleRegisterConversationNavigation,
                                onRequestComposerFocus: handleRequestComposerFocus,
                                onMessageSent: handleConversationMessageSent,
                                autocompleteFiles,
                                refreshAutocompleteFiles: handleAtTriggerActivate,
                                hasAutocompleteWorkspace,
                                machineId: activeWorkspace?.machineId ?? null,
                                workingDir: activeWorkspace?.workingDir ?? null,
                                onUploadComplete: handleAtTriggerActivate,
                              }}
                            />
                          </ResizablePanel>
                        </ResizablePanelGroup>
                      ) : activeView === 'messages' ? (
                        /* Message Feed — shown in messages view */
                        <ChatroomMessagesPanel
                          chatroomId={chatroomId}
                          onRegisterConversationNavigation={handleRegisterConversationNavigation}
                          onRequestComposerFocus={handleRequestComposerFocus}
                          footer={
                            <div className="shrink-0 border-t-2 border-chatroom-border-strong">
                              <MessageInput
                                key={chatroomId}
                                chatroomId={chatroomId}
                                onRegisterFocus={handleRegisterSendFormFocus}
                                onMessageSent={handleConversationMessageSent}
                                files={autocompleteFiles}
                                hasAutocompleteWorkspace={hasAutocompleteWorkspace}
                                onAtTriggerActivate={handleAtTriggerActivate}
                                machineId={activeWorkspace?.machineId ?? null}
                                workingDir={activeWorkspace?.workingDir ?? null}
                                onUploadComplete={handleAtTriggerActivate}
                              />
                            </div>
                          }
                        />
                      ) : activeView === 'source-control' ? (
                        sourceControlPanel
                      ) : activeView === 'pull-requests' ? (
                        /* Pull Requests — replaces the entire workspace area */
                        <PullRequestsPanel
                          machineId={activeWorkspace?.machineId ?? ''}
                          workingDir={activeWorkspace?.workingDir ?? ''}
                        />
                      ) : activeView === 'processes' ? (
                        <ProcessesPanel
                          machineId={activeWorkspace?.machineId}
                          workingDir={activeWorkspace?.workingDir}
                          commands={commandRunner.commands}
                          runs={commandRunner.runs}
                          activeRunOutput={activeRunOutput}
                          onRunCommand={handleRunFromProcessesPanel}
                          onStopCommand={(runId) => commandRunner.stopCommand(runId)}
                          onSelectRun={(runId) => commandRunner.setActiveRunId(runId)}
                          onClearRun={() => commandRunner.setActiveRunId(null)}
                          initialSelectedCommand={processesInitialCommand}
                          onConsumedInitialCommand={() => setProcessesInitialCommand(null)}
                        />
                      ) : (
                        /* Explorer view — file tabs + content or empty state (no split) */
                        <ExplorerContent
                          fileTabs={fileTabs}
                          activeWorkspace={activeWorkspace}
                          autocompleteFiles={autocompleteFiles}
                          hasAutocompleteWorkspace={hasAutocompleteWorkspace}
                          onAtTriggerActivate={handleAtTriggerActivate}
                          onOpenPreview={handleOpenPreview}
                          onOpenTableView={handleOpenTableView}
                          onSendSelectionToComposer={handleExplorerSelectionToComposer}
                          agenticFocusToken={agenticFocusToken}
                          fileMenuHandlers={dashboardFileMenuHandlers}
                        />
                      )}
                    </div>

                    {/* Sidebar Overlay for mobile - below app header */}
                    {sidebarVisible && isSmallScreen && (
                      <div
                        className={`fixed inset-0 top-14 bg-black/50 ${Z_LAYOUT_CHROME} md:hidden`}
                        onClick={toggleSidebar}
                      />
                    )}

                    {/* Sidebar - positioned below app header on mobile */}
                    {/* On desktop: transitions width to 0 when hidden so chat fills space */}
                    {/* On mobile: uses fixed positioning with translate for overlay effect */}
                    {/* This container is the sidebar's single scroll area, so agents, toolbar, command queue and task sections all scroll together. */}
                    <div
                      data-testid="agent-sidebar"
                      className={`
                ${isSmallScreen ? `fixed right-0 top-14 bottom-0 ${Z_PANEL} overscroll-contain w-72` : 'relative'}
                ${!isSmallScreen && sidebarVisible ? 'w-72' : ''}
                ${!isSmallScreen && !sidebarVisible ? 'w-0 overflow-hidden' : 'overflow-y-auto overflow-x-hidden'}
                border-l-2 border-chatroom-border-strong
                ${isSmallScreen ? 'bg-chatroom-bg-primary' : 'bg-chatroom-bg-surface backdrop-blur-xl'}
                transition-all duration-300 ease-in-out
                ${isSmallScreen ? (sidebarVisible ? 'translate-x-0' : 'translate-x-full') : ''}
              `}
                    >
                      <AgentPanel
                        chatroomId={chatroomId as Id<'chatroom_rooms'>}
                        machineId={activeWorkspace?.machineId}
                        teamStructure={agentPanelData.teamStructure}
                        lifecycle={lifecycle}
                        statusReadModel={agentPanelData.statusReadModel}
                        teamName={teamName}
                        teamId={agentPanelData.team.teamId}
                        defaultTeamId={defaultTeamId}
                        teams={teams}
                        onTeamChange={(team) =>
                          teamSwitch.requestSwitch({
                            teamStructureId: team.id,
                            teamName: team.name,
                          })
                        }
                        teamTriggerRef={teamTriggerRef}
                        isTeamSwitchBusy={teamSwitch.isBusy}
                        agentActionFeedback={agentActionFeedback}
                        onDismissAgentActionFeedback={() => setAgentActionFeedback(null)}
                        agentConfigs={agentPanelData.machineConfigs}
                        onOpenAgent={handleOpenAgent}
                        onOpenAgents={handleOpenAgents}
                        hasRunningRemoteAgents={hasRunningRemoteAgents}
                        canStopRemoteAgents={chatroomStatus?.canStop ?? false}
                        onStartAllRemoteAgents={startAll.startAllFromAgentsSidebar}
                        onStopAllRemoteAgents={handleStopAllRemoteAgents}
                        onRestartAllRemoteAgents={handleRestartAllRemoteAgents}
                        isStoppingAgents={isStoppingAgents}
                        isStartingAllAgents={
                          startAll.isBusy || chatroomStatus?.remoteAgentStatus === undefined
                        }
                      />
                      <WorkQueue
                        chatroomId={chatroomId as Id<'chatroom_rooms'>}
                        lifecycle={lifecycle}
                        onRegisterActions={handleRegisterWorkQueueActions}
                      />
                    </div>
                  </div>
                  <WorkspaceBottomBar
                    onSwitchToSourceControl={handleSwitchToSourceControl}
                    onCopied={dashboardCopySucceeded}
                    onCopyError={showDashboardCopyError}
                    isEphemeralChatroom={isEphemeralChatroom}
                  />
                </div>

                <TeamSwitchConfirmDialog
                  {...teamSwitch.dialogProps}
                  finalFocusRef={teamTriggerRef}
                />
                <PromptModal
                  isOpen={modalState.isOpen}
                  onClose={handleCloseModal}
                  role={modalState.role}
                />

                <AgentSettingsModal
                  isOpen={settingsModalOpen}
                  onClose={handleCloseSettings}
                  chatroomId={chatroomId}
                  currentTeam={currentTeamSummary}
                  initialTab={settingsInitialTab}
                />

                {agentConfigRole !== null && (
                  <AgentConfigModal
                    isOpen={isAgentConfigOpen}
                    onClose={handleCloseAgent}
                    chatroomId={chatroomId}
                    role={agentConfigRole}
                    onViewAllAgents={handleAgentViewAll}
                  />
                )}

                <FileSelectorModal
                  files={fileSelector.files}
                  recentFiles={fileSelector.recentFiles}
                  onSelectFile={handleCmdPFileSelect}
                  isLoading={fileSelector.isLoading}
                  isSyncing={fileSelector.isSyncing}
                  isNeverSynced={fileSelector.isNeverSynced}
                  loadError={fileSelector.loadError}
                  hasWorkspace={fileSelector.hasWorkspace}
                  onRefresh={fileSelector.refresh}
                />

                <FilePreviewDialog
                  filePath={fileSelector.selectedFile}
                  machineId={activeWorkspace?.machineId ?? null}
                  workingDir={activeWorkspace?.workingDir ?? null}
                  onClose={handleFilePreviewClose}
                  files={fileSelector.files}
                  onSelectFile={fileSelector.selectFile}
                  onOpenInExplorer={handleOpenInExplorer}
                  onOpenFileOnRemote={handleOpenFileOnRemote}
                  onRevealFile={canRevealFileOnMachine ? handleRevealFile : undefined}
                  openOnRemoteFeedback={previewOpenOnRemoteFeedback}
                />

                {/* Setup modal - only shown during setup mode */}
                <SetupChecklistModal
                  isOpen={isSetupMode && setupModalOpen}
                  onClose={handleCloseSetup}
                  chatroomId={chatroomId}
                  teamId={agentPanelData.team.teamId}
                  teamRoles={teamRoles}
                  teamEntryPoint={teamEntryPoint}
                  participants={participants || []}
                  chatroomName={displayName}
                  onRenameChatroom={handleRenameChatroom}
                />

                {/* First-open Trio to Trio v2 migration prompt. */}
                <TrioMigrationPromptDialog {...trioMigration.promptProps} />

                {/* Saved Command Modal */}
                <SavedCommandModal
                  isOpen={savedCommandModalOpen}
                  chatroomId={chatroomId}
                  onClose={handleCloseSavedCommandModal}
                  initial={savedCommandEditTarget}
                  existingNamesByScope={existingNamesByScope}
                  defaultScope={savedCommandEditTarget ? undefined : savedCommandCreateScope}
                  isEphemeralChatroom={isEphemeralChatroom}
                />

                {/* Mobile ephemeral listing, below the listing sidebar breakpoint. */}
                {showEphemeralListing && (
                  <EphemeralChatroomsSheet
                    open={ephemeralSheetOpen}
                    onOpenChange={setEphemeralSheetOpen}
                    parentChatroomId={chatroomId as Id<'chatroom_rooms'>}
                    parentName={displayName}
                    newChatroomDisabled={newEphemeralEntry.disabled}
                    newChatroomReason={newEphemeralEntry.reason}
                    onNewChatroom={handleOpenNewEphemeralChatroomDialog}
                  />
                )}

                {/* New Ephemeral Chatroom dialog, opened from the mobile entries and palette. */}
                <NewEphemeralChatroomDialog
                  parentChatroomId={chatroomId as Id<'chatroom_rooms'>}
                  onAfterClose={handleRequestComposerFocus}
                />

                {/* Command Palette (Cmd+Shift+P) */}
                <CommandPalette
                  chatroomId={chatroomId}
                  workspaceId={activeWorkspace?.workspaceId ?? null}
                  commands={commands}
                  inlineCommand={inlineCommand}
                />
                <WorkspaceCommandsAggregator
                  chatroomId={chatroomId}
                  workspaces={chatroomWorkspaces}
                  callbacks={workspaceCommandCallbacks}
                  onCommandsChange={setWorkspaceCommands}
                />

                {/* Terminal Output Panel */}
                <TerminalOutputPanel
                  open={terminalOpen}
                  onOpenChange={setTerminalOpen}
                  commandName={activeRunOutput.run?.commandName ?? null}
                  status={activeRunOutput.run?.status ?? null}
                  terminationReason={activeRunOutput.run?.terminationReason}
                  output={activeRunOutput.chunks.map((c: any) => c.content).join('')}
                  onStop={() => {
                    if (commandRunner.activeRunId) {
                      commandRunner.stopCommand(commandRunner.activeRunId);
                    }
                  }}
                  onRestart={() => {
                    const run = activeRunOutput.run;
                    if (run) {
                      const cmd = commandRunner.commands.find(
                        (c: any) => c.name === run.commandName
                      );
                      if (cmd) {
                        handleRunCommand(cmd.name, cmd.script);
                      }
                    }
                  }}
                />
              </>
            </WorkspaceFileLinkProvider>
          </PendingFileHighlightProvider>
        </PromptsProvider>
      </StartInNewSessionPreferenceProvider>
    </AttachmentsProvider>
  );
}
