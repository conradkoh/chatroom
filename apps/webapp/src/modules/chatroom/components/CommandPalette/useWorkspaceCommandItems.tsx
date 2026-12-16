'use client';

import {
  ClipboardCopy,
  Code2,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  PanelBottomOpen,
  Terminal,
  ScrollText,
  Waypoints,
} from 'lucide-react';
import { useMemo } from 'react';
import { SiGithub } from 'react-icons/si';

import type { CommandItem } from './types';
import { workspaceCommandBlacklistKey } from '../../lib/workspaceCommandBlacklistKey';
import { getWorkspaceDisplayHostname } from '../../types/workspace';
import type { Workspace } from '../../types/workspace';
import { useWorkspaceGit } from '../../workspace/hooks/useWorkspaceGit';
import { copyWorkspacePathToClipboard } from '../../workspace/utils/clipboard';

import type { LocalActionType } from '@/hooks/useSendLocalAction';
import { toRepoHttpsUrl } from '@/lib/git-url';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface WorkspaceCommandCallbacks {
  sendAction: (
    machineId: string,
    action: LocalActionType,
    workingDir: string,
    options?: { chatroomId?: string }
  ) => void;
  openExternalUrl: (url: string) => void;
  onOpenGitPanel: (tab?: string) => void;
  /** Called after a copy command succeeds. The host may clear its copy failure. */
  onCopied?: () => void;
  /** Called with the failure message when a copy command fails. */
  onCopyError?: (message: string) => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a detail string for workspace disambiguation.
 * Shows hostname + last directory component of workingDir.
 * Only shown when isMulti is true.
 */
function getWorkspaceDetail(workspace: Workspace, isMulti: boolean): string | undefined {
  if (!isMulti) return undefined;
  const hostname = getWorkspaceDisplayHostname(workspace);
  const dir = workspace.workingDir;
  // Show last path component for brevity, or full path if short
  const shortDir = dir.split('/').filter(Boolean).pop() ?? dir;
  return `${hostname} — ${shortDir}`;
}

/** Basename only — full paths let parent segments (e.g. Repos) false-match queries like "repo". */
function getWorkingDirBasename(workingDir: string): string {
  return workingDir.split('/').filter(Boolean).pop() ?? workingDir;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * Generate command palette items for a single workspace.
 *
 * Calls `useWorkspaceGit` internally and derives machine actions from workspace metadata.
 * Must be called from a component that renders once per workspace.
 *
 * @param workspace  - The workspace to generate commands for.
 * @param isMulti    - Whether there are multiple workspaces (adds hostname suffix to labels).
 * @param callbacks  - Shared callbacks for executing workspace actions.
 */
export function useWorkspaceCommandItems(
  workspace: Workspace,
  isMulti: boolean,
  callbacks: WorkspaceCommandCallbacks,
  chatroomId?: string
): CommandItem[] {
  const machineId = workspace.machineId ?? '';
  const workingDir = workspace.workingDir;
  const gitState = useWorkspaceGit(machineId, workingDir);
  const { sendAction, openExternalUrl, onOpenGitPanel, onCopied, onCopyError } = callbacks;

  return useMemo(() => {
    const items: CommandItem[] = [];
    const wsKey = workspace.id; // unique key per workspace
    const detail = getWorkspaceDetail(workspace, isMulti);
    const hostname = getWorkspaceDisplayHostname(workspace);
    const workingDirBasename = getWorkingDirBasename(workingDir);

    // Machine actions are available for registered machines; failures are handled when invoked.
    if (workspace.machineId) {
      items.push({
        id: `ws-${wsKey}-open-vscode`,
        blacklistKey: workspaceCommandBlacklistKey('open-vscode'),
        label: 'Machine: Open in VS Code',
        detail,
        icon: <Code2 size={14} />,
        category: 'Actions',
        keywords: ['vscode', 'editor', hostname, workingDirBasename],
        action: () => sendAction(machineId, 'open-vscode', workingDir),
      });

      items.push({
        id: `ws-${wsKey}-open-github-desktop`,
        blacklistKey: workspaceCommandBlacklistKey('open-github-desktop'),
        label: 'Machine: Open in GitHub Desktop',
        detail,
        icon: <SiGithub size={14} />,
        category: 'Actions',
        keywords: ['github desktop', hostname, workingDirBasename],
        action: () => sendAction(machineId, 'open-github-desktop', workingDir),
      });

      items.push({
        id: `ws-${wsKey}-copy-workspace-path`,
        blacklistKey: workspaceCommandBlacklistKey('copy-workspace-path'),
        label: 'Machine: Copy Workspace Path',
        detail,
        icon: <ClipboardCopy size={14} />,
        category: 'Actions',
        keywords: ['copy', 'path', 'clipboard', hostname, workingDirBasename],
        action: () => {
          void copyWorkspacePathToClipboard(workingDir).then((result) => {
            if (result.ok) onCopied?.();
            else onCopyError?.(result.message);
          });
        },
      });

      items.push({
        id: `ws-${wsKey}-open-finder`,
        blacklistKey: workspaceCommandBlacklistKey('open-finder'),
        label: 'Machine: Open in Finder',
        detail,
        icon: <FolderOpen size={14} />,
        category: 'Actions',
        keywords: ['finder', 'folder', hostname, workingDirBasename],
        action: () => sendAction(machineId, 'open-finder', workingDir),
      });

      items.push({
        id: `ws-${wsKey}-open-cursor`,
        blacklistKey: workspaceCommandBlacklistKey('open-cursor'),
        label: 'Machine: Open in Cursor',
        detail,
        icon: <Terminal size={14} />,
        category: 'Actions',
        keywords: ['cursor', 'editor', hostname, workingDirBasename],
        action: () => sendAction(machineId, 'open-cursor', workingDir),
      });
      items.push({
        id: `ws-${wsKey}-view-daemon-logs`,
        blacklistKey: workspaceCommandBlacklistKey('view-daemon-logs'),
        label: 'Machine: View Daemon Logs',
        detail,
        icon: <ScrollText size={14} />,
        category: 'Actions',
        keywords: ['daemon', 'logs', 'local web', hostname, workingDirBasename],
        action: () =>
          sendAction(machineId, 'open-daemon-logs' as LocalActionType, workingDir, { chatroomId }),
      });
      items.push({
        id: `ws-${wsKey}-manage-ai-gateway`,
        blacklistKey: workspaceCommandBlacklistKey('manage-ai-gateway'),
        label: 'Machine: Manage AI Gateway',
        detail,
        icon: <Waypoints size={14} />,
        category: 'Actions',
        keywords: [
          'gateway',
          'ai gateway',
          'ai',
          'keys',
          'local web',
          'daemon',
          hostname,
          workingDirBasename,
        ],
        action: () => sendAction(machineId, 'open-ai-gateway' as LocalActionType, workingDir),
      });
    }

    // Git-derived commands
    if (gitState.status === 'available') {
      const origin = gitState.remotes.find((r) => r.name === 'origin');
      const repoUrl = origin ? toRepoHttpsUrl(origin.url) : null;
      const pr = gitState.openPullRequests?.[0];

      if (repoUrl) {
        items.push({
          id: `ws-${wsKey}-view-github-prs`,
          blacklistKey: workspaceCommandBlacklistKey('view-github-prs'),
          label: 'Github: View My Pull Requests',
          detail,
          icon: <SiGithub size={14} />,
          category: 'Actions',
          keywords: ['PR', 'PRs', hostname, workingDirBasename],
          action: () => openExternalUrl(`${repoUrl}/pulls/@me`),
        });

        items.push({
          id: `ws-${wsKey}-view-all-prs`,
          blacklistKey: workspaceCommandBlacklistKey('view-all-prs'),
          label: 'Github: View All Pull Requests',
          detail,
          icon: <SiGithub size={14} />,
          category: 'Actions',
          keywords: [
            'PR',
            'PRs',
            'pull request',
            'pull requests',
            'all',
            'all open',
            hostname,
            workingDirBasename,
          ],
          action: () => openExternalUrl(`${repoUrl}/pulls`),
        });

        items.push({
          id: `ws-${wsKey}-view-review-requested-prs`,
          blacklistKey: workspaceCommandBlacklistKey('view-review-requested-prs'),
          label: 'Github: View Pull Requests Pending My Review',
          detail,
          icon: <SiGithub size={14} />,
          category: 'Actions',
          keywords: [
            'PR',
            'PRs',
            'pull request',
            'pull requests',
            'review',
            'review requested',
            'pending',
            'pending review',
            'awaiting review',
            hostname,
            workingDirBasename,
          ],
          action: () => openExternalUrl(`${repoUrl}/pulls/review-requested/@me`),
        });

        items.push({
          id: `ws-${wsKey}-view-repo`,
          blacklistKey: workspaceCommandBlacklistKey('view-repo'),
          label: 'Github: View Repository',
          detail,
          icon: <SiGithub size={14} />,
          category: 'Actions',
          keywords: ['repo', 'repository', 'github', hostname, workingDirBasename],
          action: () => openExternalUrl(repoUrl),
        });
      }

      if (pr) {
        items.push({
          id: `ws-${wsKey}-view-current-pr`,
          blacklistKey: workspaceCommandBlacklistKey('view-current-pr'),
          label: 'Github: View Current Pull Request',
          detail,
          icon: <GitPullRequest size={14} />,
          category: 'Actions',
          keywords: ['PR', 'pull request', 'Github PR', hostname, workingDirBasename],
          action: () => openExternalUrl(pr.url),
        });

        items.push({
          id: `ws-${wsKey}-review-prs`,
          blacklistKey: workspaceCommandBlacklistKey('review-prs'),
          label: 'Chatroom: Review Pull Requests',
          detail,
          icon: <GitPullRequest size={14} />,
          category: 'Actions',
          keywords: ['PR', 'PRs', 'Review', hostname, workingDirBasename],
          action: () => onOpenGitPanel(),
        });
      }

      // Git diff command - opens git panel with changes tab
      items.push({
        id: `ws-${wsKey}-git-diff`,
        blacklistKey: workspaceCommandBlacklistKey('git-diff'),
        label: 'Git: Show Current Changes',
        detail,
        icon: <GitBranch size={14} />,
        category: 'Actions',
        keywords: ['git diff', 'changes', 'diff', hostname, workingDirBasename],
        action: () => onOpenGitPanel('diff'),
      });

      // Git pull command - runs git pull on the working directory
      items.push({
        id: `ws-${wsKey}-git-pull`,
        blacklistKey: workspaceCommandBlacklistKey('git-pull'),
        label: 'Git: Pull from Remote',
        detail: `${hostname}:${workspace.workingDir.split('/').pop()}`,
        icon: <GitPullRequest size={14} />,
        category: 'Actions',
        keywords: ['git pull', 'pull', 'fetch', hostname, workingDirBasename],
        action: async () => {
          // Use type assertion since Convex types haven't been regenerated yet
          await sendAction(machineId, 'git-pull' as LocalActionType, workspace.workingDir);
        },
      });
    }

    // Workspace details
    items.push({
      id: `ws-${wsKey}-workspace-details`,
      blacklistKey: workspaceCommandBlacklistKey('workspace-details'),
      label: 'Machine: Workspace Details',
      detail,
      icon: <PanelBottomOpen size={14} />,
      category: 'Actions',
      keywords: ['workspace', 'details', hostname, workingDirBasename],
      action: onOpenGitPanel,
    });

    return items;
  }, [
    workspace,
    isMulti,
    gitState,
    machineId,
    workingDir,
    sendAction,
    openExternalUrl,
    onOpenGitPanel,
    onCopied,
    onCopyError,
    chatroomId,
  ]);
}
