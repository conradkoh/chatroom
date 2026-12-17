'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderPlus,
  FolderX,
  MoreHorizontal,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { VscCollapseAll } from 'react-icons/vsc';

import { NewFileDialog } from './NewFileDialog';
import { NewFolderDialog } from './NewFolderDialog';
import { RenameDialog } from './RenameDialog';
import { UploadFileDialog } from './UploadFileDialog';
import { WorkspaceFileExplorer, type ExplorerDeleteTarget } from './WorkspaceFileExplorer';
import { WorkspaceUploadProgressList } from './WorkspaceUploadProgressList';
import { useWorkspaceFileContextMenu, useWorkspaceFileMenuContent } from '../file-menu';
import type { WorkspaceFileMenuProps, WorkspaceFileMenuVisibility } from '../file-menu';
import type { WorkspaceTreeSyncFeedback } from '../files/useRequestWorkspaceFileTree';
import { useExplorerFileDrop } from '../hooks/useExplorerFileDrop';
import { useExplorerNewFileOps } from '../hooks/useExplorerNewFileOps';
import type { UseFileTabsReturn } from '../hooks/useFileTabs';
import { useOpenFileOnRemote } from '../hooks/useOpenFileOnRemote';
import { useWorkspaceFileDelete } from '../hooks/useWorkspaceFileDelete';
import { useWorkspaceUploadJobs } from '../hooks/useWorkspaceUploadJobs';
import { basename } from '../utils/diff-parser';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TRUNCATED_FILE_COPY_MESSAGE, type CopySucceededInfo } from '@/hooks/useCopyOwnedFeedback';
import { useFeedback } from '@/hooks/useFeedback';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface FileExplorerPanelHandle {
  refresh: () => void;
}

async function confirmDeleteInBackground(
  path: string,
  requestId: Id<'chatroom_workspaceFileWriteRequests'>,
  confirmDelete: (requestId: Id<'chatroom_workspaceFileWriteRequests'>) => Promise<void>,
  explorerFileOps: ReturnType<typeof useExplorerNewFileOps>,
  onRefresh: () => void
): Promise<void> {
  try {
    await confirmDelete(requestId);
    explorerFileOps.onFileDeleteConfirmed(path);
    onRefresh();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'File delete failed';
    explorerFileOps.onFileDeleteFailed(path, message);
    onRefresh();
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ExplorerContextTarget =
  { kind: 'root' } | { kind: 'node'; path: string; type: 'file' | 'directory' };

interface FileExplorerPanelProps {
  chatroomId?: string;
  machineId: string | null;
  workingDir: string | null;
  /** Whether file-tree data synchronization is enabled for this workspace. When false the panel shows a read-only disabled state pointing to Settings. */
  fileTreeSyncEnabled?: boolean;
  fileTabs: UseFileTabsReturn;
  onFileSelect?: (filePath: string) => void;
  onFileDoubleClick?: (filePath: string) => void;
  /** When set, auto-expand tree to reveal this file path (always honored) */
  revealPath?: string | null;
  /** The currently active file tab path; used for sync when preference is enabled */
  activeTabPath: string | null;
  /** Whether Explorer↔active-editor sync is enabled */
  explorerSyncEnabled: boolean;
  /** Toggle for Explorer↔active-editor sync */
  onToggleSync: (enabled: boolean) => void;
  /** Called after a new file is created from the explorer */
  onFileCreated?: (filePath: string) => void;
  /** Called when background create succeeds */
  onFileCreateConfirmed?: (filePath: string) => void;
  /** Called when background create fails after optimistic open */
  onFileCreateFailed?: (filePath: string, error: string) => void;
  /** Called after a file is deleted from the explorer */
  onFileDeleted?: (filePath: string) => void;
}

// fallow-ignore-next-line complexity
function ExplorerPanelHeader({
  explorerSyncEnabled,
  onToggleSync,
}: {
  explorerSyncEnabled?: boolean;
  onToggleSync?: (enabled: boolean) => void;
}) {
  const showMenu = onToggleSync != null;

  return (
    <div className="px-3 py-2 border-b border-chatroom-border-strong flex items-center justify-between shrink-0">
      <span className={`${chatroomLabelClassName} text-chatroom-text-muted`}>Explorer</span>
      {showMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            type="button"
            className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer rounded-none p-0.5"
            aria-label="Explorer options"
          >
            <MoreHorizontal size={13} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            {onToggleSync ? (
              <DropdownMenuCheckboxItem
                checked={explorerSyncEnabled}
                onCheckedChange={onToggleSync}
              >
                Sync with active editor
              </DropdownMenuCheckboxItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function getRootExpandedStorageKey(chatroomId?: string, workingDir?: string) {
  return `fileExplorer:rootExpanded:${chatroomId ?? 'global'}:${workingDir ?? ''}`;
}

function readRootExpanded(storageKey: string): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function writeRootExpanded(storageKey: string, expanded: boolean) {
  try {
    localStorage.setItem(storageKey, String(expanded));
  } catch {}
}

function ExplorerRootFolderHeader({
  workingDir,
  rootExpanded,
  onToggleRoot,
  onNewFile,
  onNewFolder,
  onRefresh,
  onCollapseAll,
}: {
  workingDir: string;
  rootExpanded: boolean;
  onToggleRoot: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onRefresh: () => void;
  onCollapseAll: () => void;
}) {
  const rootLabel = basename(workingDir.replace(/\/$/, '')) || workingDir;

  return (
    <div className="px-2 py-1 border-b border-chatroom-border-strong flex items-center gap-1 shrink-0 min-w-0">
      <button
        type="button"
        className="flex items-center gap-1 min-w-0 flex-1 text-left text-sm text-chatroom-text-secondary hover:text-chatroom-text-primary transition-colors cursor-pointer select-none"
        onClick={onToggleRoot}
        aria-expanded={rootExpanded}
        aria-label={`${rootExpanded ? 'Collapse' : 'Expand'} workspace folder ${rootLabel}`}
      >
        <span className="w-4 h-4 flex items-center justify-center shrink-0">
          {rootExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
        <span className="truncate font-medium">{rootLabel}</span>
      </button>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer"
          onClick={onNewFile}
          title="New file"
          aria-label="New file"
        >
          <FilePlus size={13} />
        </button>
        <button
          type="button"
          className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer"
          onClick={onNewFolder}
          title="New folder"
          aria-label="New folder"
        >
          <FolderPlus size={13} />
        </button>
        <button
          type="button"
          className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer"
          onClick={onRefresh}
          title="Refresh files"
          aria-label="Refresh files"
        >
          <RefreshCw size={13} />
        </button>
        <button
          type="button"
          className="text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors cursor-pointer"
          onClick={onCollapseAll}
          title="Collapse all folders"
          aria-label="Collapse all folders"
        >
          <VscCollapseAll size={13} />
        </button>
      </div>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export const FileExplorerPanel = memo(
  forwardRef<FileExplorerPanelHandle, FileExplorerPanelProps>(
    // fallow-ignore-next-line complexity
    function FileExplorerPanel(
      {
        chatroomId,
        machineId,
        workingDir,
        fileTreeSyncEnabled = false,
        fileTabs,
        onFileSelect,
        onFileDoubleClick,
        revealPath,
        activeTabPath,
        explorerSyncEnabled,
        onToggleSync,
        onFileCreated,
        onFileCreateFailed,
        onFileCreateConfirmed,
        onFileDeleted,
      },
      ref
    ) {
      const [refreshSignal, setRefreshSignal] = useState(0);
      const [collapseAllSignal, setCollapseAllSignal] = useState(0);
      const [filterQuery, setFilterQuery] = useState('');
      const rootExpandedStorageKey = getRootExpandedStorageKey(chatroomId, workingDir ?? undefined);
      const [rootExpanded, setRootExpanded] = useState(() =>
        readRootExpanded(rootExpandedStorageKey)
      );
      const [newFileOpen, setNewFileOpen] = useState(false);
      const [newFileDefaultDir, setNewFileDefaultDir] = useState('');
      const [newFolderOpen, setNewFolderOpen] = useState(false);
      const [newFolderDefaultDir, setNewFolderDefaultDir] = useState('');
      const [renameOpen, setRenameOpen] = useState(false);
      const [renameTarget, setRenameTarget] = useState<{
        path: string;
        type: 'file' | 'directory';
      } | null>(null);
      const [deleteTarget, setDeleteTarget] = useState<ExplorerDeleteTarget | null>(null);
      const {
        feedback,
        error: showExplorerError,
        show: showExplorerFeedback,
        clear: clearExplorerFeedback,
      } = useFeedback();
      // True while the slot holds a tree-sync failure. Only tree-sync attempts may clear it.
      const treeSyncErrorShownRef = useRef(false);
      // True while the slot holds a copy failure or a truncated-copy warning. Only a copy may clear it.
      const copyFeedbackShownRef = useRef(false);
      // File-op and drop errors. Every writer to the slot except tree-sync and copy goes through here.
      const showFileOpError = useCallback(
        (message: string) => {
          treeSyncErrorShownRef.current = false;
          copyFeedbackShownRef.current = false;
          showExplorerError(message);
        },
        [showExplorerError]
      );
      const showCopyError = useCallback(
        (message: string) => {
          treeSyncErrorShownRef.current = false;
          copyFeedbackShownRef.current = true;
          showExplorerError(message);
        },
        [showExplorerError]
      );
      // A truncated copy shows the warning. Any other copy success clears only copy-owned feedback.
      const copySucceeded = useCallback(
        (info?: CopySucceededInfo) => {
          if (info?.truncated) {
            treeSyncErrorShownRef.current = false;
            copyFeedbackShownRef.current = true;
            showExplorerFeedback('warning', TRUNCATED_FILE_COPY_MESSAGE);
            return;
          }
          if (!copyFeedbackShownRef.current) return;
          copyFeedbackShownRef.current = false;
          clearExplorerFeedback();
        },
        [clearExplorerFeedback, showExplorerFeedback]
      );
      const treeSyncFeedback = useMemo<WorkspaceTreeSyncFeedback>(
        () => ({
          // Clear only a tree-sync failure. A file-op or copy failure in this slot must survive
          // the explorer's refresh, which runs right after it is shown.
          onAttempt: () => {
            if (!treeSyncErrorShownRef.current) return;
            treeSyncErrorShownRef.current = false;
            clearExplorerFeedback();
          },
          onError: (message) => {
            treeSyncErrorShownRef.current = true;
            copyFeedbackShownRef.current = false;
            showExplorerError(message);
          },
        }),
        [clearExplorerFeedback, showExplorerError]
      );
      const { trackContextMenuFile, getMenuContentStateForPath } = useWorkspaceFileMenuContent(
        machineId ?? null,
        workingDir ?? null
      );
      const { openAtPointer: openContextMenuAtPointer, contextMenu } = useWorkspaceFileContextMenu(
        getMenuContentStateForPath
      );

      const { requestDelete, confirmDelete } = useWorkspaceFileDelete({
        machineId: machineId ?? '',
        workingDir: workingDir ?? '',
      });
      const explorerFileOps = useExplorerNewFileOps(fileTabs, showFileOpError);
      const { openFileOnRemote } = useOpenFileOnRemote(machineId ?? '', workingDir ?? '');
      // Open-on-remote is neither copy- nor tree-sync-owned. Every attempt clears the slot first.
      const clearOpenOnRemoteFeedback = useCallback(() => {
        treeSyncErrorShownRef.current = false;
        copyFeedbackShownRef.current = false;
        clearExplorerFeedback();
      }, [clearExplorerFeedback]);
      // A download is neither copy- nor tree-sync-owned. Every start clears the slot.
      const startDownload = useCallback(() => {
        treeSyncErrorShownRef.current = false;
        copyFeedbackShownRef.current = false;
        clearExplorerFeedback();
      }, [clearExplorerFeedback]);

      const openFileOnRemoteFromExplorer = useCallback(
        (filePath: string) => {
          clearOpenOnRemoteFeedback();
          void openFileOnRemote(filePath).then((outcome) => {
            if (outcome.status === 'error') {
              showFileOpError(outcome.message);
            } else if (outcome.status === 'syncing') {
              treeSyncErrorShownRef.current = false;
              copyFeedbackShownRef.current = false;
              showExplorerFeedback('info', outcome.message);
            }
          });
        },
        [clearOpenOnRemoteFeedback, openFileOnRemote, showExplorerFeedback, showFileOpError]
      );
      const {
        dropHighlightPath,
        uploadDialogOpen,
        pendingUpload,
        remainingCount,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        handleUploadDialogOpenChange,
      } = useExplorerFileDrop({ onBlocked: showFileOpError });

      const openNewFileDialog = useCallback(
        (defaultDir = '') => {
          clearExplorerFeedback();
          setNewFileDefaultDir(defaultDir);
          setNewFileOpen(true);
        },
        [clearExplorerFeedback]
      );

      const openNewFolderDialog = useCallback(
        (defaultDir = '') => {
          clearExplorerFeedback();
          setNewFolderDefaultDir(defaultDir);
          setNewFolderOpen(true);
        },
        [clearExplorerFeedback]
      );

      useEffect(() => {
        setRootExpanded(readRootExpanded(rootExpandedStorageKey));
      }, [rootExpandedStorageKey]);

      const toggleRootExpanded = useCallback(() => {
        setRootExpanded((prev) => {
          const next = !prev;
          writeRootExpanded(rootExpandedStorageKey, next);
          return next;
        });
      }, [rootExpandedStorageKey]);

      const openRenameDialog = useCallback(
        (path: string, type: 'file' | 'directory') => {
          clearExplorerFeedback();
          setRenameTarget({ path, type });
          setRenameOpen(true);
        },
        [clearExplorerFeedback]
      );

      // fallow-ignore-next-line complexity
      const buildFileMenuProps = useCallback(
        (target: ExplorerContextTarget): WorkspaceFileMenuProps | null => {
          if (target.kind === 'root') {
            return {
              state: { relativePath: '', workingDir },
              handlers: {
                onNewFile: () => openNewFileDialog(''),
                onNewFolder: () => openNewFolderDialog(''),
              },
              visibility: { newFile: true, newFolder: true },
            };
          }

          const isFile = target.type === 'file';
          const isDir = target.type === 'directory';
          const path = target.path;

          const visibility: WorkspaceFileMenuVisibility = {
            copyFileName: true,
            copyRelativePath: true,
            copyFullPath: true,
            copyFileContent: isFile,
            openFileOnRemote: isFile,
            rename: true,
            delete: true,
            newFile: isDir,
            newFolder: isDir,
          };

          if (isFile && path) {
            trackContextMenuFile(path);
          }

          return {
            state: {
              relativePath: path,
              workingDir,
              nodeType: target.type,
            },
            handlers: {
              onOpenFileOnRemote: isFile ? () => openFileOnRemoteFromExplorer(path) : undefined,
              onRename: () => openRenameDialog(path, target.type),
              onDelete: () => setDeleteTarget({ path, type: target.type }),
              onNewFile: isDir ? () => openNewFileDialog(path) : undefined,
              onNewFolder: isDir ? () => openNewFolderDialog(path) : undefined,
              // A copy outcome is copy-owned. A truncated copy shows the warning; any other success clears only copy-owned feedback.
              onCopied: copySucceeded,
              onCopyError: showCopyError,
              onDownloadStart: startDownload,
              onDownloadError: showFileOpError,
            },
            visibility,
          };
        },
        [
          workingDir,
          openFileOnRemoteFromExplorer,
          openRenameDialog,
          trackContextMenuFile,
          copySucceeded,
          showCopyError,
          startDownload,
          showFileOpError,
        ]
      );

      // When sync is enabled, the active tab path becomes the effective reveal/select target.
      // When disabled, only external revealPath requests (e.g. "Open in Explorer") are honored.
      const effectiveSelectedPath = useMemo<string | null>(() => {
        if (explorerSyncEnabled && activeTabPath) return activeTabPath;
        return null;
      }, [explorerSyncEnabled, activeTabPath]);
      const effectiveRevealPath = revealPath ?? effectiveSelectedPath;

      const refreshExplorer = useCallback(() => {
        setRefreshSignal((signal) => signal + 1);
      }, []);

      useImperativeHandle(ref, () => ({ refresh: refreshExplorer }), [refreshExplorer]);

      const { jobs, startUpload, dismissJob } = useWorkspaceUploadJobs({
        machineId,
        workingDir,
        onUploadComplete: (filePath) => {
          refreshExplorer();
          explorerFileOps.onFileCreated(filePath);
        },
        // A failed upload is reported only by its progress row, which persists until dismissed.
        errorDismissMs: false,
      });

      // fallow-ignore-next-line complexity
      const handleConfirmDelete = useCallback(async () => {
        if (!deleteTarget) return;
        const path = deleteTarget.path;
        setDeleteTarget(null);
        clearExplorerFeedback();

        try {
          const { requestId } = await requestDelete(path);
          explorerFileOps.onFileDeleteSubmitted(path);
          onFileDeleted?.(path);
          refreshExplorer();
          void confirmDeleteInBackground(
            path,
            requestId,
            confirmDelete,
            explorerFileOps,
            refreshExplorer
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : 'File delete failed';
          showFileOpError(message);
        }
      }, [
        clearExplorerFeedback,
        confirmDelete,
        deleteTarget,
        explorerFileOps,
        onFileDeleted,
        requestDelete,
        refreshExplorer,
        showFileOpError,
      ]);

      if (!machineId || !workingDir) {
        return (
          <div className="h-full flex flex-col min-w-0">
            <ExplorerPanelHeader
              explorerSyncEnabled={explorerSyncEnabled}
              onToggleSync={onToggleSync}
            />
            <div className="flex flex-1 items-center justify-center text-chatroom-text-muted text-xs px-4 text-center">
              No workspace connected
            </div>
          </div>
        );
      }

      if (!fileTreeSyncEnabled) {
        return (
          <div className="h-full flex flex-col min-w-0">
            <ExplorerPanelHeader
              explorerSyncEnabled={explorerSyncEnabled}
              onToggleSync={onToggleSync}
            />
            <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-3 px-6 text-center">
              <FolderX className="text-chatroom-text-muted" size={32} aria-hidden />
              <p className="text-sm font-semibold text-chatroom-text-primary">
                Workspace file tree syncing is disabled
              </p>
              <p className="max-w-64 text-xs text-chatroom-text-secondary">
                Enable file tree sync in Settings → Workspaces to browse this workspace&apos;s
                files.
              </p>
            </div>
          </div>
        );
      }

      return (
        <div className="h-full flex flex-col min-w-0">
          <ExplorerPanelHeader
            explorerSyncEnabled={explorerSyncEnabled}
            onToggleSync={onToggleSync}
          />

          <NewFileDialog
            open={newFileOpen}
            onOpenChange={setNewFileOpen}
            machineId={machineId}
            workingDir={workingDir}
            defaultDir={newFileDefaultDir}
            onCreated={(filePath) => {
              explorerFileOps.onFileCreated(filePath);
              onFileCreated?.(filePath);
            }}
            onCreateFailed={(filePath, error) => {
              explorerFileOps.onFileCreateFailed(filePath, error);
              onFileCreateFailed?.(filePath, error);
            }}
            onCreateConfirmed={(filePath) => {
              explorerFileOps.onFileCreateConfirmed(filePath);
              onFileCreateConfirmed?.(filePath);
            }}
            onExplorerRefresh={refreshExplorer}
          />

          <NewFolderDialog
            open={newFolderOpen}
            onOpenChange={setNewFolderOpen}
            machineId={machineId}
            workingDir={workingDir}
            defaultDir={newFolderDefaultDir}
            onCreated={() => refreshExplorer()}
            onCreateFailed={(_dirPath, message) => showFileOpError(message)}
            onCreateConfirmed={() => refreshExplorer()}
            onExplorerRefresh={refreshExplorer}
          />

          <RenameDialog
            open={renameOpen}
            onOpenChange={setRenameOpen}
            machineId={machineId}
            workingDir={workingDir}
            targetPath={renameTarget?.path ?? ''}
            targetType={renameTarget?.type ?? 'file'}
            onRenamed={(oldPath, newPath) => {
              explorerFileOps.onFileRenamed(oldPath, newPath);
              refreshExplorer();
            }}
            onRenameFailed={(oldPath, error) => {
              explorerFileOps.onFileRenameFailed(oldPath, error);
              refreshExplorer();
            }}
            onRenameConfirmed={(oldPath, newPath) => {
              explorerFileOps.onFileRenameConfirmed(oldPath, newPath);
              refreshExplorer();
            }}
            onExplorerRefresh={refreshExplorer}
          />

          <UploadFileDialog
            open={uploadDialogOpen}
            onOpenChange={handleUploadDialogOpenChange}
            targetDir={pendingUpload?.targetDir ?? ''}
            file={pendingUpload?.file ?? null}
            remainingCount={remainingCount}
            onUploaded={() => refreshExplorer()}
            onStartUpload={startUpload}
          />

          <AlertDialog
            open={deleteTarget !== null}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {deleteTarget?.type === 'directory' ? 'Delete folder?' : 'Delete file?'}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {deleteTarget?.type === 'directory' ? (
                    <>
                      This will permanently delete the folder{' '}
                      <span className="font-mono text-chatroom-text-primary">
                        {deleteTarget.path}
                      </span>{' '}
                      and all of its contents from the workspace.
                    </>
                  ) : (
                    <>
                      This will permanently delete{' '}
                      <span className="font-mono text-chatroom-text-primary">
                        {deleteTarget?.path}
                      </span>{' '}
                      from the workspace.
                    </>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(event) => {
                    event.preventDefault();
                    void handleConfirmDelete();
                  }}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {/* Filename filter */}
          <div className="px-2 py-1.5 border-b border-chatroom-border-strong shrink-0">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-chatroom-bg-secondary border border-chatroom-border rounded-none">
              <Search size={12} className="text-chatroom-text-muted shrink-0" />
              <input
                type="search"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Filter files…"
                aria-label="Filter files in explorer"
                className="w-full bg-transparent text-[12px] text-chatroom-text-primary placeholder:text-chatroom-text-muted outline-none"
              />
            </div>
          </div>

          {feedback ? (
            <div className="shrink-0 border-b border-chatroom-border-strong">
              <InlineFeedback
                feedback={feedback}
                onDismiss={clearExplorerFeedback}
                data-testid="explorer-feedback"
                className="mx-2 my-1.5"
              />
            </div>
          ) : null}

          {/* Tree content */}
          <div
            className={`flex flex-1 flex-col min-h-0 overflow-hidden ${
              dropHighlightPath === '' ? 'ring-2 ring-inset ring-chatroom-accent/40' : ''
            }`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={(event) => {
              clearExplorerFeedback();
              handleDrop(event);
            }}
            onContextMenu={(event) => {
              if ((event.target as HTMLElement).closest('[data-tree-node]')) return;
              const props = buildFileMenuProps({ kind: 'root' });
              if (props) openContextMenuAtPointer(event, props);
            }}
          >
            <ExplorerRootFolderHeader
              workingDir={workingDir}
              rootExpanded={rootExpanded}
              onToggleRoot={toggleRootExpanded}
              onNewFile={() => openNewFileDialog('')}
              onNewFolder={() => openNewFolderDialog('')}
              onRefresh={refreshExplorer}
              onCollapseAll={() => setCollapseAllSignal((signal) => signal + 1)}
            />

            {rootExpanded ? (
              <WorkspaceFileExplorer
                refreshSignal={refreshSignal}
                collapseAllSignal={collapseAllSignal}
                chatroomId={chatroomId}
                machineId={machineId}
                workingDir={workingDir}
                onFileSelect={onFileSelect}
                onFileDoubleClick={onFileDoubleClick}
                revealPath={effectiveRevealPath}
                selectedPath={effectiveSelectedPath}
                filterQuery={filterQuery}
                dropHighlightPath={dropHighlightPath}
                treeSyncFeedback={treeSyncFeedback}
                onNodeContextMenu={(node, event) => {
                  const target: ExplorerContextTarget = {
                    kind: 'node',
                    path: node.path,
                    type: node.type,
                  };
                  const props = buildFileMenuProps(target);
                  if (props) openContextMenuAtPointer(event, props);
                }}
                onEmptyAreaContextMenu={(event) => {
                  const props = buildFileMenuProps({ kind: 'root' });
                  if (props) openContextMenuAtPointer(event, props);
                }}
              />
            ) : null}
          </div>

          {jobs.length > 0 ? (
            <WorkspaceUploadProgressList jobs={jobs} onDismiss={dismissJob} />
          ) : null}

          {contextMenu}
        </div>
      );
    }
  )
);
