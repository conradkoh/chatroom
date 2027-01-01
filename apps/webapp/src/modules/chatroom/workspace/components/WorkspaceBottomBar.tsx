/**
 * Workspace Bottom Bar
 *
 * VS Code-style status bar at the bottom of the chatroom that displays
 * workspace information horizontally.
 *
 * Layout: <workspace selector> | <spacer> <remote>  <branch>  <diff stat>
 *
 * Interactions:
 * - Click workspace selector → dropdown to switch workspaces, sub-menu for local actions
 * - Click remote → popover with all remotes
 * - Click diff stat / "Clean" → opens full-screen git panel
 */

'use client';

/* eslint-disable @typescript-eslint/no-non-null-assertion -- legacy non-null assertions in git popover branches */

import {
  ArrowRightLeft,
  ChevronDown,
  ClipboardCopy,
  Code2,
  ExternalLink,
  FolderOpen,
  GitBranch,
  GitPullRequest as GitPullRequestIcon,
  PanelBottomOpen,
  Terminal,
} from 'lucide-react';
import type { ComponentType, CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { memo, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { SiGithub, SiGitlab, SiBitbucket } from 'react-icons/si';

import {
  CommitStatusIndicator,
  getConclusionIcon,
  getConclusionLabel,
  getStatusIcon,
  isFailingCheckRun,
} from './CommitStatusIndicator';
import { GitDiffStatClickable, InlineDiffStat } from './shared';
import { formatBranchLabel } from '../../components/ephemeral/ephemeralRowState';
import { getChatroomMobileFooterSafeAreaStyle } from '../../components/shared/chatroomMobileSafeArea';
import { useChatroomWorkspace } from '../../context/ChatroomWorkspaceContext';
import { SwitchWorkspaceDialog } from '../../features/switch-workspace/SwitchWorkspaceDialog';
import type { Workspace } from '../../types/workspace';
import { getWorkspaceDisplayHostname } from '../../types/workspace';
import { useWorkspaceGit, useGitRefresh } from '../hooks/useWorkspaceGit';
import type { GitPullRequest, GitRemote, CommitStatusSummary } from '../types/git';
import { copyWorkspacePathToClipboard } from '../utils/clipboard';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  FixedModal,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
  FixedModalBody,
} from '@/components/ui/fixed-modal';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useDaemonConnected } from '@/hooks/useDaemonConnected';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import {
  isMainChatComposerFocused,
  useMainChatComposerKeyboardInset,
  useVisualViewportKeyboardInset,
  useVisualViewportOffsetTop,
  useVisualViewportScale,
} from '@/hooks/useMobileKeyboard';
import { useSendLocalAction } from '@/hooks/useSendLocalAction';
import { toRepoHttpsUrl } from '@/lib/git-url';
import { cn } from '@/lib/utils';

// ─── Types ────────────────────────────────────────────────────────────────────

interface WorkspaceBottomBarProps {
  /** Switches the activity bar to the Source Control view. */
  onSwitchToSourceControl?: () => void;
  /** @deprecated No longer used; removal planned. */
  onRegisterOpenGitPanel?: (open: (tab?: string) => void) => void;
  /** Called after a workspace-path copy succeeds. The dashboard may clear its copy failure. */
  onCopied?: () => void;
  /** Called with the failure message when a workspace-path copy fails. */
  onCopyError?: (message: string) => void;
}

/** A workspace guaranteed to have a machineId. */
type WorkspaceWithMachine = Workspace & { machineId: string };

// ─── Constants ────────────────────────────────────────────────────────────────

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getWorkspaceName(workingDir: string): string {
  return workingDir.split('/').filter(Boolean).pop() ?? workingDir;
}

type GitPlatform = 'github' | 'gitlab' | 'bitbucket' | 'generic';

function detectPlatform(remoteUrl: string): GitPlatform {
  const httpsUrl = toRepoHttpsUrl(remoteUrl);
  const hostname = httpsUrl
    ? (() => {
        try {
          return new URL(httpsUrl).hostname.toLowerCase();
        } catch {
          return '';
        }
      })()
    : '';
  if (hostname.includes('github.com')) return 'github';
  if (hostname.includes('gitlab.com') || hostname.includes('gitlab')) return 'gitlab';
  if (hostname.includes('bitbucket.org') || hostname.includes('bitbucket')) return 'bitbucket';
  return 'generic';
}

const PLATFORM_LABELS: Record<GitPlatform, string> = {
  github: 'Github',
  gitlab: 'Gitlab',
  bitbucket: 'Bitbucket',
  generic: 'Repository',
};

function getPlatformLabel(remoteUrl: string): string {
  return PLATFORM_LABELS[detectPlatform(remoteUrl)];
}

const PLATFORM_ICONS: Record<GitPlatform, ComponentType<{ size?: number; className?: string }>> = {
  github: SiGithub,
  gitlab: SiGitlab,
  bitbucket: SiBitbucket,
  generic: ExternalLink,
};

function getPlatformIcon(remoteUrl: string): ComponentType<{ size?: number; className?: string }> {
  return PLATFORM_ICONS[detectPlatform(remoteUrl)];
}

// ─── Derived Git State ────────────────────────────────────────────────────────

/**
 * Derived values from workspace git state, shared across desktop and mobile components.
 * Avoids duplicating the same derivation logic in multiple components.
 */
interface DerivedGitInfo {
  isAvailable: boolean;
  isLoading: boolean;
  hasPR: boolean;
  branchDisplay: string;
  primaryRemote: GitRemote | undefined;
  repoHttpsUrl: string | null;
  isGitHubRepo: boolean;
  hasBranchActions: boolean;
  /** Remotes array (empty when not available). */
  remotes: GitRemote[];
  /** Open pull requests (empty when not available). */
  openPullRequests: GitPullRequest[];
  /** Diff stat (zeros when not available). */
  diffStat: { filesChanged: number; insertions: number; deletions: number };
  /** CI/CD status for the current branch head commit. */
  headCommitStatus: CommitStatusSummary | null;
  commitsAhead: number;
  commitsBehind: number;
}

function useDerivedGitInfo(workspace: WorkspaceWithMachine, isLocal: boolean): DerivedGitInfo {
  const gitState = useWorkspaceGit(workspace.machineId, workspace.workingDir);
  const isAvailable = gitState.status === 'available';
  const isLoading = gitState.status === 'loading';

  // Safely extract fields from the available state, defaulting for other states
  const remotes = isAvailable ? gitState.remotes : [];
  const openPullRequests = isAvailable ? gitState.openPullRequests : [];
  const diffStat = isAvailable
    ? gitState.diffStat
    : { filesChanged: 0, insertions: 0, deletions: 0 };
  const headCommitStatus = (isAvailable ? gitState.headCommitStatus : null) ?? null;
  const commitsAhead = isAvailable ? gitState.commitsAhead : 0;
  const commitsBehind = isAvailable ? gitState.commitsBehind : 0;

  const hasPR = openPullRequests.length > 0;
  const branchDisplay = isAvailable ? (formatBranchLabel(gitState.branch) ?? '') : '';

  const primaryRemote = remotes.find((r) => r.name === 'origin') ?? remotes[0];
  const repoHttpsUrl = primaryRemote ? toRepoHttpsUrl(primaryRemote.url) : null;
  const isGitHubRepo = primaryRemote ? detectPlatform(primaryRemote.url) === 'github' : false;

  const hasBranchActions = isLocal || !!repoHttpsUrl;

  return {
    isAvailable,
    isLoading,
    hasPR,
    branchDisplay,
    primaryRemote,
    repoHttpsUrl,
    isGitHubRepo,
    hasBranchActions,
    remotes,
    openPullRequests,
    diffStat,
    headCommitStatus,
    commitsAhead,
    commitsBehind,
  };
}

// ─── RemotePopover ────────────────────────────────────────────────────────────

/**
 * Clickable remote indicator that opens a popover with all remotes.
 * Shows the preferred remote (origin first) as the trigger.
 */
const RemotePopover = memo(function RemotePopover({ remotes }: { remotes: GitRemote[] }) {
  if (remotes.length === 0) return null;

  // Prefer "origin" as the display remote
  const primaryRemote = remotes.find((r) => r.name === 'origin') ?? remotes[0]!;
  const PrimaryIcon = getPlatformIcon(primaryRemote.url);
  const primaryHttpsUrl = toRepoHttpsUrl(primaryRemote.url);

  // Single remote — just render a link, no popover needed
  if (remotes.length === 1) {
    if (primaryHttpsUrl) {
      return (
        <a
          href={primaryHttpsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[11px] text-chatroom-text-secondary hover:text-chatroom-text-primary transition-colors font-mono uppercase tracking-wider"
          title={primaryRemote.url}
        >
          <PrimaryIcon size={11} className="shrink-0" />
          {primaryRemote.name}
        </a>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] text-chatroom-text-muted font-mono uppercase tracking-wider"
        title={primaryRemote.url}
      >
        <PrimaryIcon size={11} className="shrink-0" />
        {primaryRemote.name}
      </span>
    );
  }

  // Multiple remotes — popover
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="inline-flex items-center gap-1 text-[11px] text-chatroom-text-secondary hover:text-chatroom-text-primary transition-colors font-mono uppercase tracking-wider"
        title="View remotes"
      >
        <PrimaryIcon size={11} className="shrink-0" />
        {primaryRemote.name}
        <ChevronDown size={9} className="text-chatroom-text-muted" />
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-auto min-w-[180px] p-1">
        {remotes.map((remote) => {
          const RemoteIcon = getPlatformIcon(remote.url);
          const httpsUrl = toRepoHttpsUrl(remote.url);
          return httpsUrl ? (
            <a
              key={remote.name}
              href={httpsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-2 py-1.5 text-[11px] font-mono uppercase tracking-wider text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
              title={remote.url}
            >
              <RemoteIcon size={11} className="shrink-0" />
              {remote.name}
            </a>
          ) : (
            <div
              key={remote.name}
              className="flex items-center gap-2 px-2 py-1.5 text-[11px] font-mono uppercase tracking-wider text-chatroom-text-muted"
              title={remote.url}
            >
              <RemoteIcon size={11} className="shrink-0" />
              {remote.name}
            </div>
          );
        })}
      </PopoverContent>
    </Popover>
  );
});

// ─── WorkspaceStatusContent ───────────────────────────────────────────────────

/**
 * Right-aligned git info: <remote>  <branch>  <diff stat | clean>
 * Branch is clickable → popover with "Open in GitHub Desktop" + "View PR on GitHub".
 * Diff stat is clickable → opens git panel.
 */
const WorkspaceStatusContent = memo(function WorkspaceStatusContent({
  workspace,
  onOpenGitPanel,
}: {
  workspace: WorkspaceWithMachine;
  onOpenGitPanel: () => void;
}) {
  const { isConnected: isLocal } = useDaemonConnected(workspace.machineId);
  const sendAction = useSendLocalAction();
  const {
    isAvailable,
    isLoading,
    hasPR,
    branchDisplay,
    repoHttpsUrl,
    isGitHubRepo,
    primaryRemote,
    remotes,
    openPullRequests,
    diffStat,
    headCommitStatus,
    commitsAhead,
    commitsBehind,
  } = useDerivedGitInfo(workspace, isLocal);

  const platformLabel = primaryRemote ? getPlatformLabel(primaryRemote.url) : 'Repository';

  const { refresh: refreshGitState } = useGitRefresh(workspace.machineId, workspace.workingDir);
  const [isSyncing, setIsSyncing] = useState(false);

  const handleSync = useCallback(async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      await sendAction(workspace.machineId, 'git-sync', workspace.workingDir);
      refreshGitState();
    } finally {
      setTimeout(() => setIsSyncing(false), 1500);
    }
  }, [isSyncing, sendAction, workspace.machineId, workspace.workingDir, refreshGitState]);

  // Show the popover if there's anything to show (local actions or repo link)
  const hasPopoverContent = isLocal || repoHttpsUrl;

  return (
    <div className="flex items-center gap-4 min-w-0 flex-1 px-4">
      {/* Spacer pushes everything to the right */}
      <div className="flex-1" />

      {isAvailable && (
        <>
          {/* Remote (first item, right-aligned) */}
          {remotes.length > 0 && <RemotePopover remotes={remotes} />}

          {/* Branch + PR + CI status — grouped together */}
          <div className="inline-flex items-center gap-0.5 shrink-0">
            {hasPopoverContent ? (
              <Popover>
                <PopoverTrigger
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 text-[11px] font-mono shrink-0 px-1.5 py-0.5 rounded-none transition-colors',
                    hasPR
                      ? 'text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50'
                      : 'text-chatroom-text-secondary hover:bg-chatroom-bg-hover/50'
                  )}
                  title={hasPR ? openPullRequests[0]!.title : branchDisplay}
                >
                  {hasPR ? (
                    <GitPullRequestIcon size={11} className="shrink-0" />
                  ) : (
                    <GitBranch size={11} className="shrink-0" />
                  )}
                  <span className="uppercase tracking-wider">{branchDisplay}</span>
                  {hasPR && <span>(#{openPullRequests[0]!.prNumber})</span>}
                </PopoverTrigger>
                <PopoverContent align="end" side="top" className="w-auto min-w-[200px] p-1">
                  {isLocal && (
                    <button
                      type="button"
                      onClick={() =>
                        void sendAction(
                          workspace.machineId,
                          'open-github-desktop',
                          workspace.workingDir
                        )
                      }
                      className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                    >
                      <SiGithub size={12} className="shrink-0" />
                      Open in GitHub Desktop
                    </button>
                  )}
                  {repoHttpsUrl &&
                    (hasPR ? (
                      <a
                        href={openPullRequests[0]!.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
                      >
                        {isGitHubRepo ? (
                          <SiGithub size={12} className="shrink-0" />
                        ) : (
                          <ExternalLink size={12} className="shrink-0" />
                        )}
                        {`View PR #${openPullRequests[0]!.prNumber} on GitHub`}
                      </a>
                    ) : (
                      <span className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-chatroom-text-muted cursor-not-allowed rounded-none">
                        {isGitHubRepo ? (
                          <SiGithub size={12} className="shrink-0 opacity-50" />
                        ) : (
                          <ExternalLink size={12} className="shrink-0 opacity-50" />
                        )}
                        View PR on GitHub
                      </span>
                    ))}
                  {repoHttpsUrl && (
                    <a
                      href={repoHttpsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
                    >
                      {isGitHubRepo ? (
                        <SiGithub size={12} className="shrink-0" />
                      ) : (
                        <ExternalLink size={12} className="shrink-0" />
                      )}
                      {`${platformLabel}: View Repository`}
                    </a>
                  )}
                </PopoverContent>
              </Popover>
            ) : (
              /* No popover content — static branch display */
              <div className="inline-flex items-center gap-1 text-[11px] font-mono shrink-0">
                <GitBranch size={11} className="text-chatroom-text-muted shrink-0" />
                <span className="text-chatroom-text-secondary uppercase tracking-wider">
                  {branchDisplay}
                </span>
              </div>
            )}
            {headCommitStatus && <CommitStatusIndicator status={headCommitStatus} />}
          </div>

          {/* Diff stats — clickable, opens git panel; sync is a sibling button when shown */}
          <GitDiffStatClickable
            diffStat={diffStat}
            showFileCount={true}
            commitsAhead={commitsAhead}
            commitsBehind={commitsBehind}
            isLocal={isLocal}
            isSyncing={isSyncing}
            onSync={handleSync}
            onOpenGitPanel={onOpenGitPanel}
          />
        </>
      )}

      {/* Loading state */}
      {isLoading && <span className="text-[10px] text-chatroom-text-muted">loading…</span>}
    </div>
  );
});

// ─── MobileStatusContent ──────────────────────────────────────────────────

/**
 * Compact status for the mobile bottom bar.
 * Left: workspace name and machine (same labels as the desktop selector).
 * Right: branch + PR number, commit status, and diff stat (same order as desktop).
 * Read-only: the enclosing bar button opens MobileWorkspaceModal.
 */
const MobileStatusContent = memo(function MobileStatusContent({
  workspace,
}: {
  workspace: WorkspaceWithMachine;
}) {
  const {
    isAvailable,
    isLoading,
    hasPR,
    branchDisplay,
    openPullRequests,
    diffStat,
    headCommitStatus,
    commitsAhead,
    commitsBehind,
  } = useDerivedGitInfo(workspace, false);

  const workspaceName = getWorkspaceName(workspace.workingDir);
  const machineLabel = getWorkspaceDisplayHostname(workspace);

  return (
    <div
      data-testid="mobile-status-content"
      className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
    >
      {/* Left: workspace info — mirrors the desktop selector label */}
      <div data-testid="mobile-workspace-info" className="flex min-w-0 flex-1 items-center gap-1.5">
        <FolderOpen size={11} className="shrink-0 text-chatroom-text-muted" />
        <span
          data-testid="mobile-workspace-name"
          className="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-chatroom-text-primary"
        >
          {workspaceName}
        </span>
        <span
          data-testid="mobile-machine-label"
          className="hidden min-[360px]:block max-w-[72px] shrink-0 truncate text-[10px] uppercase tracking-wider text-chatroom-text-muted"
        >
          {machineLabel}
        </span>
      </div>

      {/* Right: branch, commit status, diff stat — mirrors the desktop right group */}
      {isAvailable && (
        <div
          data-testid="mobile-status-group"
          className="ml-auto flex min-w-0 max-w-[62%] items-center gap-1.5"
        >
          <div className="inline-flex min-w-0 items-center gap-1 text-[11px] font-mono">
            {hasPR ? (
              <GitPullRequestIcon size={11} className="shrink-0 text-chatroom-text-muted" />
            ) : (
              <GitBranch size={11} className="shrink-0 text-chatroom-text-muted" />
            )}
            <span
              data-testid="mobile-branch-label"
              className="min-w-0 truncate uppercase tracking-wider text-chatroom-text-secondary"
            >
              {branchDisplay}
            </span>
            {hasPR && (
              <span className="shrink-0 text-chatroom-text-muted">
                (#{openPullRequests[0]!.prNumber})
              </span>
            )}
          </div>

          {headCommitStatus && (
            <CommitStatusIndicator status={headCommitStatus} interactive={false} />
          )}

          <span
            data-testid="mobile-diff-stat"
            className="hidden min-[360px]:flex shrink-0 items-center"
          >
            <InlineDiffStat
              diffStat={diffStat}
              showFileCount={false}
              commitsAhead={commitsAhead}
              commitsBehind={commitsBehind}
            />
          </span>
        </div>
      )}

      {isLoading && (
        <span
          data-testid="mobile-git-loading"
          className="ml-auto shrink-0 text-[10px] text-chatroom-text-muted"
        >
          loading…
        </span>
      )}
    </div>
  );
});

// ─── MobileChecksSection ──────────────────────────────────────────────────────

function getChecksSummaryText(status: CommitStatusSummary, failingCount: number): string {
  if (status.checkRuns.length === 0 && status.totalCount === 0) return 'No checks';
  const checkWord = status.totalCount === 1 ? 'check' : 'checks';
  if (failingCount > 0) return `${failingCount} failing · ${status.totalCount} ${checkWord}`;
  return `${status.state} · ${status.totalCount} ${checkWord}`;
}

function isFailureCheckState(state: string, failingCount: number): boolean {
  return state === 'failure' || state === 'error' || failingCount > 0;
}

/**
 * Inline checks block for the mobile workspace modal.
 * Shows the summary and every failing check run with no popover or inner scroll.
 */
const MobileChecksSection = memo(function MobileChecksSection({
  status,
}: {
  status: CommitStatusSummary;
}) {
  const failingRuns = status.checkRuns.filter(isFailingCheckRun);
  const summaryText = getChecksSummaryText(status, failingRuns.length);
  const showNoDetails = status.checkRuns.length === 0 && status.totalCount > 0;

  return (
    <div data-testid="mobile-checks-section" className="flex flex-col gap-0.5 px-2 py-1">
      <div className="flex items-center gap-1.5 min-w-0 min-h-6">
        <span className="inline-flex shrink-0">{getStatusIcon(status.state)}</span>
        <span
          data-testid="mobile-checks-summary"
          className={cn(
            'text-[10px] font-bold uppercase tracking-wider truncate min-w-0',
            isFailureCheckState(status.state, failingRuns.length)
              ? 'text-chatroom-status-error'
              : 'text-chatroom-text-secondary'
          )}
        >
          {summaryText}
        </span>
      </div>

      {failingRuns.map((run, index) => (
        <div
          key={`${run.name}-${index}`}
          data-testid="mobile-failing-check"
          className="flex items-center gap-1.5 min-w-0 min-h-6 pl-[19px]"
        >
          {getConclusionIcon(run.conclusion, run.status)}
          <span className="text-[12px] text-chatroom-text-primary truncate flex-1 min-w-0">
            {run.name}
          </span>
          <span className="text-[10px] text-chatroom-status-error uppercase tracking-wider shrink-0">
            {getConclusionLabel(run.conclusion, run.status)}
          </span>
        </div>
      ))}

      {showNoDetails && (
        <span
          data-testid="mobile-checks-no-details"
          className="pl-[19px] min-h-4 text-[11px] leading-4 text-chatroom-text-muted"
        >
          No check runs found
        </span>
      )}
    </div>
  );
});

// ─── MobileWorkspaceModal ─────────────────────────────────────────────────────

/**
 * Fullscreen modal with workspace details in vertical layout for mobile.
 *
 * Four rows, each clickable to expand contextual actions:
 * 1. <folder> <machine name> → switch workspace / open details / local actions
 * 2. <origin> → show all remotes
 * 3. <branch> <pr> → open PR on GitHub / open in GitHub Desktop
 * 4. <diff> → open git details modal
 */
const MobileWorkspaceModal = memo(function MobileWorkspaceModal({
  workspace,
  allWorkspaces,
  onClose,
  onOpenGitPanel,
  onSwitchWorkspace,
  onRequestSwitch,
  switchDisabled,
  sendAction,
  onCopied,
  onCopyError,
}: {
  workspace: WorkspaceWithMachine;
  allWorkspaces: WorkspaceWithMachine[];
  onClose: () => void;
  onOpenGitPanel: () => void;
  onSwitchWorkspace: (workspaceId: string) => void;
  onRequestSwitch: () => void;
  switchDisabled: boolean;
  sendAction: (
    machineId: string,
    action: 'open-vscode' | 'open-finder' | 'open-github-desktop' | 'open-cursor',
    workingDir: string
  ) => void;
  onCopied?: () => void;
  onCopyError?: (message: string) => void;
}) {
  const { isConnected: isLocal } = useDaemonConnected(workspace.machineId);
  const {
    isAvailable,
    isLoading,
    hasPR,
    branchDisplay,
    repoHttpsUrl,
    isGitHubRepo,
    hasBranchActions,
    remotes,
    openPullRequests,
    diffStat,
    primaryRemote,
    headCommitStatus,
    commitsAhead,
    commitsBehind,
  } = useDerivedGitInfo(workspace, isLocal);
  const [workspaceExpanded, setWorkspaceExpanded] = useState(true);
  const [remoteExpanded, setRemoteExpanded] = useState(true);
  const [branchExpanded, setBranchExpanded] = useState(true);

  const PrimaryRemoteIcon = primaryRemote ? getPlatformIcon(primaryRemote.url) : null;
  const platformLabel = primaryRemote ? getPlatformLabel(primaryRemote.url) : 'Repository';
  const hasMultipleWorkspaces = allWorkspaces.length > 1;
  const hasWorkspaceActions = hasMultipleWorkspaces || isLocal;
  const hasRemoteActions = remotes.length > 1;

  return (
    <FixedModal isOpen onClose={onClose} maxWidth="max-w-[96vw]">
      <FixedModalContent>
        <FixedModalHeader onClose={onClose}>
          <FixedModalTitle>
            <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-primary">
              Workspace
            </span>
          </FixedModalTitle>
        </FixedModalHeader>
        <FixedModalBody className="p-2">
          <div className="flex flex-col gap-0.5">
            {/* Row 1: Workspace / Machine */}
            <div className="flex flex-col">
              {hasWorkspaceActions ? (
                <button
                  type="button"
                  data-testid="mobile-workspace-header"
                  data-expanded={workspaceExpanded}
                  onClick={() => setWorkspaceExpanded((prev) => !prev)}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors text-left w-full"
                >
                  <FolderOpen size={14} className="text-chatroom-text-muted shrink-0" />
                  <span className="text-[12px] font-bold text-chatroom-text-primary uppercase tracking-wider truncate">
                    {getWorkspaceName(workspace.workingDir)}
                  </span>
                  <span className="text-[11px] text-chatroom-text-muted truncate">
                    {getWorkspaceDisplayHostname(workspace)}
                  </span>
                  <ChevronDown
                    size={12}
                    className={cn(
                      'text-chatroom-text-muted shrink-0 transition-transform ml-auto',
                      workspaceExpanded && 'rotate-180'
                    )}
                  />
                </button>
              ) : (
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <FolderOpen size={14} className="text-chatroom-text-muted shrink-0" />
                  <span className="text-[12px] font-bold text-chatroom-text-primary uppercase tracking-wider truncate">
                    {getWorkspaceName(workspace.workingDir)}
                  </span>
                  <span className="text-[11px] text-chatroom-text-muted truncate">
                    {getWorkspaceDisplayHostname(workspace)}
                  </span>
                </div>
              )}
              {hasWorkspaceActions && workspaceExpanded && (
                <div className="flex flex-col gap-0.5 ml-3 pl-4 border-l-2 border-chatroom-border-strong mb-1">
                  {/* Switch workspace options */}
                  {hasMultipleWorkspaces &&
                    allWorkspaces
                      .filter((ws) => ws.id !== workspace.id)
                      .map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => {
                            onSwitchWorkspace(ws.id);
                          }}
                          className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                        >
                          <FolderOpen size={12} className="shrink-0" />
                          <span className="font-mono uppercase tracking-wider truncate">
                            {getWorkspaceName(ws.workingDir)}
                          </span>
                          <span className="text-[10px] text-chatroom-text-muted truncate">
                            {getWorkspaceDisplayHostname(ws)}
                          </span>
                        </button>
                      ))}
                  {/* Open workspace details */}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenGitPanel();
                    }}
                    className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                  >
                    <PanelBottomOpen size={12} className="shrink-0" />
                    Open workspace details
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void copyWorkspacePathToClipboard(workspace.workingDir).then((result) => {
                        if (result.ok) onCopied?.();
                        else onCopyError?.(result.message);
                      });
                      onClose();
                    }}
                    className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                  >
                    <ClipboardCopy size={12} className="shrink-0" />
                    Copy workspace path
                  </button>
                  {/* Local actions */}
                  {isLocal && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void sendAction(workspace.machineId, 'open-finder', workspace.workingDir);
                          onClose();
                        }}
                        className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                      >
                        <FolderOpen size={12} className="shrink-0" />
                        Open in Finder
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void sendAction(workspace.machineId, 'open-vscode', workspace.workingDir);
                          onClose();
                        }}
                        className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                      >
                        <Code2 size={12} className="shrink-0" />
                        Open in VS Code
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void sendAction(workspace.machineId, 'open-cursor', workspace.workingDir);
                          onClose();
                        }}
                        className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                      >
                        <Terminal size={12} className="shrink-0" />
                        Open in Cursor
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {isAvailable && (
              <>
                {/* Row 2: Remote / Origin */}
                {remotes.length > 0 && PrimaryRemoteIcon && (
                  <div className="flex flex-col">
                    {hasRemoteActions ? (
                      <button
                        type="button"
                        data-testid="mobile-remote-header"
                        data-expanded={remoteExpanded}
                        onClick={() => setRemoteExpanded((prev) => !prev)}
                        className="flex items-center gap-2 px-3 py-2.5 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors text-left w-full"
                      >
                        <PrimaryRemoteIcon
                          size={14}
                          className="text-chatroom-text-muted shrink-0"
                        />
                        <span className="text-[12px] text-chatroom-text-secondary font-mono uppercase tracking-wider">
                          {primaryRemote!.name}
                        </span>
                        <ChevronDown
                          size={12}
                          className={cn(
                            'text-chatroom-text-muted shrink-0 transition-transform ml-auto',
                            remoteExpanded && 'rotate-180'
                          )}
                        />
                      </button>
                    ) : (
                      /* Single remote — link or static display */
                      (() => {
                        const httpsUrl = toRepoHttpsUrl(primaryRemote!.url);
                        return httpsUrl ? (
                          <a
                            href={httpsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 px-3 py-2.5 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors"
                          >
                            <PrimaryRemoteIcon
                              size={14}
                              className="text-chatroom-text-muted shrink-0"
                            />
                            <span className="text-[12px] text-chatroom-text-secondary font-mono uppercase tracking-wider">
                              {primaryRemote!.name}
                            </span>
                          </a>
                        ) : (
                          <div className="flex items-center gap-2 px-3 py-2.5">
                            <PrimaryRemoteIcon
                              size={14}
                              className="text-chatroom-text-muted shrink-0"
                            />
                            <span className="text-[12px] text-chatroom-text-muted font-mono uppercase tracking-wider">
                              {primaryRemote!.name}
                            </span>
                          </div>
                        );
                      })()
                    )}
                    {hasRemoteActions && remoteExpanded && (
                      <div className="flex flex-col gap-0.5 ml-3 pl-4 border-l-2 border-chatroom-border-strong mb-1">
                        {remotes.map((remote) => {
                          const RemoteIcon = getPlatformIcon(remote.url);
                          const httpsUrl = toRepoHttpsUrl(remote.url);
                          return httpsUrl ? (
                            <a
                              key={remote.name}
                              href={httpsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
                            >
                              <RemoteIcon size={12} className="shrink-0" />
                              {remote.name}
                            </a>
                          ) : (
                            <div
                              key={remote.name}
                              className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-muted"
                            >
                              <RemoteIcon size={12} className="shrink-0" />
                              {remote.name}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Row 3: Branch + PR */}
                <div className="flex flex-col">
                  {hasBranchActions ? (
                    <button
                      type="button"
                      data-testid="mobile-branch-header"
                      data-expanded={branchExpanded}
                      onClick={() => setBranchExpanded((prev) => !prev)}
                      className="flex items-center gap-2 px-3 py-2.5 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors text-left w-full"
                    >
                      {hasPR ? (
                        <GitPullRequestIcon
                          size={14}
                          className="text-chatroom-text-muted shrink-0"
                        />
                      ) : (
                        <GitBranch size={14} className="text-chatroom-text-muted shrink-0" />
                      )}
                      <span className="text-[12px] text-chatroom-text-secondary font-mono uppercase tracking-wider truncate">
                        {branchDisplay}
                      </span>
                      {hasPR && (
                        <span className="text-[12px] text-chatroom-text-muted shrink-0">
                          (#{openPullRequests[0]!.prNumber})
                        </span>
                      )}
                      <ChevronDown
                        size={12}
                        className={cn(
                          'text-chatroom-text-muted shrink-0 transition-transform ml-auto',
                          branchExpanded && 'rotate-180'
                        )}
                      />
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <GitBranch size={14} className="text-chatroom-text-muted shrink-0" />
                      <span className="text-[12px] text-chatroom-text-secondary font-mono uppercase tracking-wider">
                        {branchDisplay}
                      </span>
                    </div>
                  )}
                  {(headCommitStatus || (hasBranchActions && branchExpanded)) && (
                    <div className="flex flex-col gap-0.5 ml-3 pl-4 border-l-2 border-chatroom-border-strong mb-1">
                      {headCommitStatus && <MobileChecksSection status={headCommitStatus} />}
                      {hasBranchActions && branchExpanded && (
                        <>
                          {isLocal && (
                            <button
                              type="button"
                              onClick={() => {
                                void sendAction(
                                  workspace.machineId,
                                  'open-github-desktop',
                                  workspace.workingDir
                                );
                                onClose();
                              }}
                              className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors w-full text-left"
                            >
                              <SiGithub size={12} className="shrink-0" />
                              Open in GitHub Desktop
                            </button>
                          )}
                          {repoHttpsUrl &&
                            (hasPR ? (
                              <a
                                href={openPullRequests[0]!.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
                                onClick={onClose}
                              >
                                {isGitHubRepo ? (
                                  <SiGithub size={12} className="shrink-0" />
                                ) : (
                                  <ExternalLink size={12} className="shrink-0" />
                                )}
                                {`View PR #${openPullRequests[0]!.prNumber} on GitHub`}
                              </a>
                            ) : (
                              <span className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-muted cursor-not-allowed rounded-none">
                                {isGitHubRepo ? (
                                  <SiGithub size={12} className="shrink-0 opacity-50" />
                                ) : (
                                  <ExternalLink size={12} className="shrink-0 opacity-50" />
                                )}
                                View PR on GitHub
                              </span>
                            ))}
                          {repoHttpsUrl && (
                            <a
                              href={repoHttpsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-chatroom-text-secondary hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover/50 rounded-none transition-colors"
                              onClick={onClose}
                            >
                              {isGitHubRepo ? (
                                <SiGithub size={12} className="shrink-0" />
                              ) : (
                                <ExternalLink size={12} className="shrink-0" />
                              )}
                              {`${platformLabel}: View Repository`}
                            </a>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Row 4: Diff stats */}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenGitPanel();
                  }}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors text-left w-full"
                  title="Open workspace details"
                >
                  <InlineDiffStat
                    diffStat={diffStat}
                    showFileCount={true}
                    commitsAhead={commitsAhead}
                    commitsBehind={commitsBehind}
                  />
                </button>
              </>
            )}

            {isLoading && (
              <div className="flex items-center px-3 py-2.5">
                <span className="text-[11px] text-chatroom-text-muted">
                  Loading workspace info…
                </span>
              </div>
            )}
          </div>
        </FixedModalBody>
        <div
          data-testid="mobile-workspace-footer"
          className="flex-shrink-0 border-t border-chatroom-border bg-chatroom-bg-primary"
        >
          <button
            type="button"
            data-testid="switch-workspace-action-mobile"
            disabled={switchDisabled}
            onClick={onRequestSwitch}
            className="flex items-center gap-2 px-3 py-3 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors text-left w-full text-[12px] font-bold uppercase tracking-wider text-chatroom-text-primary disabled:opacity-50"
          >
            <ArrowRightLeft size={14} className="text-chatroom-text-muted shrink-0" />
            Switch workspace…
          </button>
        </div>
      </FixedModalContent>
    </FixedModal>
  );
});

// ─── WorkspaceBottomBar ───────────────────────────────────────────────────────

export const WORKSPACE_BOTTOM_BAR_KEYBOARD_SUPPRESS_THRESHOLD_PX = 120;
export const WORKSPACE_BOTTOM_BAR_KEYBOARD_INSET_SETTLE_MS = 300;
/** Pinch-zoom shrinks visualViewport, which reads as occlusion. Above this scale it is zoom, not a keyboard. */
// fallow-ignore-next-line unused-export
export const WORKSPACE_BOTTOM_BAR_MAX_KEYBOARD_VIEWPORT_SCALE = 1.01;

export function shouldSuppressWorkspaceBottomBarSafeArea(
  keyboardOccludedPx: number,
  insetSettled = true,
  viewportScale = 1
): boolean {
  if (!insetSettled) return false;
  if (viewportScale > WORKSPACE_BOTTOM_BAR_MAX_KEYBOARD_VIEWPORT_SCALE) return false;
  return keyboardOccludedPx >= WORKSPACE_BOTTOM_BAR_KEYBOARD_SUPPRESS_THRESHOLD_PX;
}

export const WORKSPACE_BOTTOM_BAR_MOBILE_BREAKPOINT_PX = 640;

/**
 * Keyboard lift height for the layout that owns the chat composer and this bar.
 * Apply it to that layout as bottom padding (`getKeyboardInsetLayoutStyle`) and keep the bar
 * itself in flow: a translated bar is painted over the composer because a translate does not
 * change layout.
 *
 * Pinch-zoom shrinks visualViewport, which reads as a keyboard occlusion. Reserving that
 * bogus value as layout padding reflows the whole column, so the lift is 0 while zoomed —
 * the same `WORKSPACE_BOTTOM_BAR_MAX_KEYBOARD_VIEWPORT_SCALE` policy the safe-area
 * suppression already uses.
 */
export function useWorkspaceBottomBarKeyboardLiftPx(mobile: boolean): number {
  const viewportScale = useVisualViewportScale(mobile);
  const composerLiftPx = useMainChatComposerKeyboardInset(mobile);
  if (viewportScale > WORKSPACE_BOTTOM_BAR_MAX_KEYBOARD_VIEWPORT_SCALE) return 0;
  return composerLiftPx;
}

export function getWorkspaceBottomBarShellStyle(
  mobile: boolean,
  suppressBottomInset: boolean
): CSSProperties {
  return getChatroomMobileFooterSafeAreaStyle(mobile, { suppressBottomInset });
}

export function WorkspaceBottomBarShell({ children }: { children: ReactNode }) {
  const isDesktop = useIsDesktop(WORKSPACE_BOTTOM_BAR_MOBILE_BREAKPOINT_PX);
  const mobile = !isDesktop;
  // Suppression: keyboard geometry only, never focus, and never while pinch-zoomed.
  const visualViewportInsetPx = useVisualViewportKeyboardInset(mobile); // Android: keyboard height
  const visualViewportOffsetTopPx = useVisualViewportOffsetTop(mobile); // iOS: keyboard height via layout scroll
  const visualViewportScale = useVisualViewportScale(mobile); // >1 means pinch-zoomed
  const keyboardOccludedPx = mobile ? visualViewportInsetPx + visualViewportOffsetTopPx : 0;
  const [insetSettled, setInsetSettled] = useState(!mobile);
  useEffect(() => {
    if (!mobile) {
      setInsetSettled(true);
      return;
    }
    setInsetSettled(false);
    const id = window.setTimeout(
      () => setInsetSettled(true),
      WORKSPACE_BOTTOM_BAR_KEYBOARD_INSET_SETTLE_MS
    );
    return () => window.clearTimeout(id);
  }, [mobile]);
  const suppressBottomInset = shouldSuppressWorkspaceBottomBarSafeArea(
    keyboardOccludedPx,
    insetSettled,
    visualViewportScale
  );

  // A tap on the bar must not blur the main composer. A blur between mousedown and click
  // removes the layout's keyboard reservation and drops the tap.
  const handleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (mobile && isMainChatComposerFocused()) e.preventDefault();
    },
    [mobile]
  );

  return (
    <div
      data-testid="workspace-bottom-bar"
      data-bottom-inset={mobile && suppressBottomInset ? 'suppressed' : 'present'}
      onMouseDown={handleMouseDown}
      className="shrink-0 border-t-2 border-chatroom-border-strong bg-chatroom-bg-primary select-none"
      style={getWorkspaceBottomBarShellStyle(mobile, suppressBottomInset)}
    >
      <div
        data-testid="workspace-bottom-bar-content"
        className={cn('flex items-center h-8 min-h-[32px]', !mobile && 'px-2')}
      >
        {children}
      </div>
    </div>
  );
}

export const WorkspaceBottomBar = memo(function WorkspaceBottomBar({
  onSwitchToSourceControl,
  onRegisterOpenGitPanel: _onRegisterOpenGitPanel, // deprecated, no-op
  onCopied,
  onCopyError,
}: WorkspaceBottomBarProps) {
  const {
    workspaces,
    activeWorkspace: selectedWorkspace,
    setPrimaryWorkspace,
    isLoading,
  } = useChatroomWorkspace();
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const desktopTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const isDesktop = useIsDesktop(WORKSPACE_BOTTOM_BAR_MOBILE_BREAKPOINT_PX);

  const openSwitch = useCallback(() => {
    setMobileModalOpen(false);
    setSwitchOpen(true);
  }, []);

  // Restores focus to the trigger that is mounted for the current breakpoint.
  const closeSwitch = useCallback(() => {
    setSwitchOpen(false);
    requestAnimationFrame(() =>
      (isDesktop ? desktopTriggerRef : mobileTriggerRef).current?.focus()
    );
  }, [isDesktop]);

  const validWorkspaces = useMemo(
    () => workspaces.filter((ws): ws is WorkspaceWithMachine => ws.machineId !== null),
    [workspaces]
  );

  const activeWorkspace = selectedWorkspace as WorkspaceWithMachine | null;

  const handleSwitchWorkspace = useCallback(
    (workspaceId: string) => {
      void setPrimaryWorkspace(workspaceId);
    },
    [setPrimaryWorkspace]
  );

  // Switch to Source Control activity view (replaces old git modal open)
  const handleOpenGitPanel = useCallback(() => {
    onSwitchToSourceControl?.();
  }, [onSwitchToSourceControl]);

  const handleOpenMobileModal = useCallback(() => {
    setMobileModalOpen(true);
  }, []);

  const handleCloseMobileModal = useCallback(() => {
    setMobileModalOpen(false);
  }, []);

  const sendAction = useSendLocalAction();

  // No valid workspace: keep the bar visible with a connect call to action instead of
  // vanishing. While the workspace list is still loading, render nothing so the call to
  // action does not flash before the load settles.
  if (validWorkspaces.length === 0) {
    if (isLoading) return null;
    return (
      <>
        <WorkspaceBottomBarShell>
          <button
            type="button"
            data-testid="connect-workspace-action"
            ref={(element) => {
              if (isDesktop) desktopTriggerRef.current = element;
              else mobileTriggerRef.current = element;
            }}
            onClick={openSwitch}
            className="flex flex-1 items-center gap-2 px-3 h-full min-w-0 hover:bg-chatroom-bg-hover/50 transition-colors"
          >
            <FolderOpen size={12} className="text-chatroom-text-muted shrink-0" />
            <span className="text-[11px] font-bold text-chatroom-text-primary uppercase tracking-wider truncate">
              Connect a workspace
            </span>
          </button>
        </WorkspaceBottomBarShell>
        {switchOpen && <SwitchWorkspaceDialog onClose={closeSwitch} />}
      </>
    );
  }

  const workspaceTriggerLabel = activeWorkspace
    ? `${getWorkspaceName(activeWorkspace.workingDir)}`
    : '';

  const workspaceMachineLabel = activeWorkspace ? getWorkspaceDisplayHostname(activeWorkspace) : '';

  return (
    <>
      {/* ── Bottom Bar ── */}
      <WorkspaceBottomBarShell>
        {isDesktop ? (
          /* Desktop: full workspace selector + status */
          <>
            {/* Workspace selector — click to switch workspaces, sub-menu for actions */}
            <DropdownMenu>
              <DropdownMenuTrigger
                type="button"
                ref={desktopTriggerRef}
                className="flex items-center gap-2 px-3 h-full hover:bg-chatroom-bg-hover/50 transition-colors border-r border-chatroom-border-strong min-w-0"
                title={activeWorkspace?.workingDir ?? ''}
              >
                <FolderOpen size={12} className="text-chatroom-text-muted shrink-0" />
                <span className="text-[11px] font-bold text-chatroom-text-primary uppercase tracking-wider truncate max-w-[340px]">
                  {workspaceTriggerLabel}
                </span>
                <span className="text-[10px] text-chatroom-text-muted uppercase tracking-wider truncate max-w-[200px]">
                  {workspaceMachineLabel}
                </span>
                <ChevronDown size={10} className="text-chatroom-text-muted shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="min-w-[280px]">
                {validWorkspaces.map((ws) => {
                  const isActive = ws.id === activeWorkspace?.id;
                  return (
                    <DropdownMenuSub key={ws.id}>
                      <DropdownMenuSubTrigger
                        className={cn(
                          'text-[11px] flex items-center gap-2 cursor-pointer py-2',
                          isActive && 'bg-chatroom-bg-hover/50'
                        )}
                        onClick={() => handleSwitchWorkspace(ws.id)}
                      >
                        <FolderOpen
                          size={12}
                          className={cn(
                            'shrink-0',
                            isActive ? 'text-chatroom-text-primary' : 'text-chatroom-text-muted'
                          )}
                        />
                        <div className="flex flex-col min-w-0 flex-1">
                          <span
                            className={cn(
                              'font-mono uppercase tracking-wider truncate',
                              isActive ? 'font-bold text-chatroom-text-primary' : ''
                            )}
                          >
                            {getWorkspaceName(ws.workingDir)}
                          </span>
                          <span className="text-[10px] text-chatroom-text-muted">
                            {getWorkspaceDisplayHostname(ws)}
                          </span>
                        </div>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="min-w-[180px]">
                        <DropdownMenuItem
                          onClick={() => {
                            handleSwitchWorkspace(ws.id);
                            handleOpenGitPanel();
                          }}
                        >
                          <PanelBottomOpen size={13} className="mr-2" />
                          Open workspace details
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            void copyWorkspacePathToClipboard(ws.workingDir).then((result) => {
                              if (result.ok) onCopied?.();
                              else onCopyError?.(result.message);
                            })
                          }
                        >
                          <ClipboardCopy size={13} className="mr-2" />
                          Copy workspace path
                        </DropdownMenuItem>
                        {ws.machineId && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() =>
                                void sendAction(ws.machineId, 'open-finder', ws.workingDir)
                              }
                            >
                              <FolderOpen size={13} className="mr-2" />
                              Open in Finder
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                void sendAction(ws.machineId, 'open-vscode', ws.workingDir)
                              }
                            >
                              <Code2 size={13} className="mr-2" />
                              Open in VS Code
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                void sendAction(ws.machineId, 'open-cursor', ws.workingDir)
                              }
                            >
                              <Terminal size={13} className="mr-2" />
                              Open in Cursor
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="switch-workspace-action"
                  disabled={isLoading || !activeWorkspace}
                  onClick={openSwitch}
                  className="text-[11px] cursor-pointer py-2"
                >
                  <ArrowRightLeft size={13} className="mr-2" />
                  Switch workspace…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Active workspace git status — right-aligned */}
            {activeWorkspace && (
              <WorkspaceStatusContent
                workspace={activeWorkspace}
                onOpenGitPanel={handleOpenGitPanel}
              />
            )}
          </>
        ) : (
          /* Mobile: entire bar is clickable → opens fullscreen modal */
          <button
            type="button"
            ref={mobileTriggerRef}
            onClick={handleOpenMobileModal}
            className="flex items-center flex-1 min-w-0 h-full hover:bg-chatroom-bg-hover/50 transition-colors"
            title="View workspace details"
          >
            {activeWorkspace ? (
              <MobileStatusContent workspace={activeWorkspace} />
            ) : (
              <div
                data-testid="mobile-workspace-empty"
                className="flex items-center gap-1 min-w-0 flex-1 overflow-hidden"
              >
                <FolderOpen size={12} className="text-chatroom-text-muted shrink-0" />
                <span className="text-[10px] uppercase tracking-wider text-chatroom-text-muted truncate">
                  No workspace
                </span>
              </div>
            )}
          </button>
        )}
      </WorkspaceBottomBarShell>

      {/* ── Mobile Workspace Modal ── */}
      {/* Mount only while open so the mobile modal owns its status observer for its visible lifetime. */}
      {!isDesktop && activeWorkspace && mobileModalOpen && (
        <MobileWorkspaceModal
          workspace={activeWorkspace}
          allWorkspaces={validWorkspaces}
          onClose={handleCloseMobileModal}
          onOpenGitPanel={handleOpenGitPanel}
          onSwitchWorkspace={handleSwitchWorkspace}
          onRequestSwitch={openSwitch}
          switchDisabled={isLoading || !activeWorkspace}
          sendAction={sendAction}
          onCopied={onCopied}
          onCopyError={onCopyError}
        />
      )}

      {switchOpen && <SwitchWorkspaceDialog onClose={closeSwitch} />}
    </>
  );
});
