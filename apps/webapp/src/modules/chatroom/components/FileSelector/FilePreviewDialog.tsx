'use client';

import {
  Loader2,
  ChevronRight,
  ChevronDown,
  FolderIcon,
  Menu,
  ChevronsDownUp,
  Search,
  Eye,
  Code2,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { isBinaryFile } from './binaryDetection';
import { FileCopyActionsMenu } from './FileCopyActionsMenu';
import { FileTypeIcon } from './fileIcons';
import { useContainedSelectAll } from './useContainedSelectAll';
import type { FileEntry } from './useFileSelector';
import {
  getFileSelectorOpen,
  subscribeActiveContextManagedDialog,
} from '../../context/contextManagedDialogsController';
import { usePendingFileHighlight } from '../../context/PendingFileHighlightContext';
import { WorkspaceFileLinkProvider } from '../../context/WorkspaceFileLinkContext';
import { RICH_TEXT_BODY_LABELS } from '../../utils/richTextBodyLabels';
import { FileContentActionBar } from '../../workspace/components/FileContentActionBar';
import {
  buildFilePreviewMenuProps,
  useWorkspaceFileContextMenu,
  type FilePreviewMenuArgs,
  type WorkspaceFileContentStatus,
} from '../../workspace/file-menu';
import {
  isMarkdownFile,
  isCsvFile,
  getDefaultViewMode,
  type FileViewMode,
  MarkdownRenderer,
  CsvTableRenderer,
  SyntaxHighlighter,
} from '../../workspace/file-renderers';
import { type FileContentResult } from '../../workspace/hooks/useFileContent';
import { useRequestWorkspaceFileContent } from '../../workspace/hooks/useRequestWorkspaceFileContent';
import { copyFileContentToClipboard } from '../../workspace/utils/clipboard';

import { InlineFeedback, type Feedback } from '@/components/inline-feedback';
import { RichTextBodyRegion } from '@/components/markdown-editor/components/RichTextBodyRegion';
import {
  FixedModal,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
  FixedModalBody,
  FixedModalSidebar,
} from '@/components/ui/fixed-modal';
import { useCopiedIndicator } from '@/hooks/useCopiedIndicator';
import { useCopyOwnedFeedback, type CopySucceededInfo } from '@/hooks/useCopyOwnedFeedback';

interface FilePreviewDialogProps {
  filePath: string | null;
  machineId: string | null;
  workingDir: string | null;
  onClose: () => void;
  /** All files from the workspace for the sidebar tree */
  files: FileEntry[];
  /** Callback when a different file is selected from the sidebar */
  onSelectFile: (filePath: string) => void;
  /** Called when user wants to open the file in the explorer view */
  onOpenInExplorer?: (filePath: string) => void;
  /** Called when user wants to open the file on the remote machine */
  onOpenFileOnRemote?: (filePath: string) => void;
  /** Called when the user wants to reveal the file on the workspace machine. */
  onRevealFile?: (filePath: string) => void;
  /** Feedback from the last open-on-remote attempt. The caller clears it on the next attempt and when the dialog closes. */
  openOnRemoteFeedback?: Feedback | null;
}

// ─── Tree Node Types ────────────────────────────────────────────────────────

interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children: TreeNode[];
}

/** Build a tree structure from flat file entries */
function buildFileTree(files: FileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  // Sort files so directories come first, then alphabetically
  const sorted = [...files].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  for (const file of sorted) {
    const parts = file.path.split('/');
    let currentLevel = root;

    for (let i = 0; i < parts.length; i++) {
      const partPath = parts.slice(0, i + 1).join('/');
      const isLast = i === parts.length - 1;

      let existing = dirMap.get(partPath);
      if (!existing) {
        existing = {
          name: parts[i],
          path: partPath,
          type: isLast ? file.type : 'directory',
          children: [],
        };
        dirMap.set(partPath, existing);
        currentLevel.push(existing);
      }
      currentLevel = existing.children;
    }
  }

  return root;
}

/** Sort tree nodes: directories first, then files, alphabetically within each */
function sortTree(nodes: TreeNode[]): TreeNode[] {
  return [...nodes]
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .map((node) => ({
      ...node,
      children: sortTree(node.children),
    }));
}

/** Parent directory paths for a file path (e.g. `a/b/c` → `a`, `a/b`). */
function parentDirPaths(selectedPath: string): Set<string> {
  const parts = selectedPath.split('/');
  const dirs = new Set<string>();
  for (let i = 1; i < parts.length; i++) {
    dirs.add(parts.slice(0, i).join('/'));
  }
  return dirs;
}

// ─── Tree Item Component ────────────────────────────────────────────────────

const TreeItem = memo(function TreeItem({
  node,
  depth,
  selectedPath,
  expandedDirs,
  onToggleDir,
  onSelectFile,
}: {
  node: TreeNode;
  depth: number;
  selectedPath: string | null;
  expandedDirs: Set<string>;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}) {
  const isExpanded = expandedDirs.has(node.path);
  const isSelected = node.path === selectedPath;
  const isDir = node.type === 'directory';
  const paddingLeft = 8 + depth * 16;

  return (
    <>
      <button
        className={`w-full flex items-center gap-1.5 py-1 pr-2 text-left text-xs transition-colors ${
          isSelected
            ? 'bg-chatroom-accent/10 text-chatroom-accent'
            : 'text-chatroom-text-muted hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover'
        }`}
        style={{ paddingLeft }}
        onClick={() => {
          if (isDir) {
            onToggleDir(node.path);
          } else {
            onSelectFile(node.path);
          }
        }}
      >
        {isDir ? (
          isExpanded ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )
        ) : (
          <span className="w-3 shrink-0" /> // spacer for alignment
        )}
        {isDir ? (
          <FolderIcon className="h-3.5 w-3.5 shrink-0 text-chatroom-text-muted" />
        ) : (
          <FileTypeIcon path={node.path} className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="truncate font-mono">{node.name}</span>
      </button>
      {isDir &&
        isExpanded &&
        node.children.map((child) => (
          <TreeItem
            key={child.path}
            node={child}
            depth={depth + 1}
            selectedPath={selectedPath}
            expandedDirs={expandedDirs}
            onToggleDir={onToggleDir}
            onSelectFile={onSelectFile}
          />
        ))}
    </>
  );
});

// ─── File Tree Sidebar ──────────────────────────────────────────────────────

const FileTreeSidebar = memo(function FileTreeSidebar({
  files,
  selectedPath,
  onSelectFile,
}: {
  files: FileEntry[];
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
}) {
  const tree = useMemo(() => sortTree(buildFileTree(files)), [files]);

  const [filter, setFilter] = useState('');

  // Auto-expand directories that contain the selected file
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => {
    if (!selectedPath) return new Set<string>();
    return parentDirPaths(selectedPath);
  });

  // When selected file changes, expand its parent directories
  useEffect(() => {
    if (!selectedPath) return;
    const dirs = parentDirPaths(selectedPath);
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      for (const dir of dirs) next.add(dir);
      return next;
    });
  }, [selectedPath]);

  const handleToggleDir = useCallback((path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const handleCollapseAll = useCallback(() => {
    setExpandedDirs(new Set<string>());
  }, []);

  // Filter tree: when filter is active, show only matching files and their parent dirs
  const filteredTree = useMemo(() => {
    if (!filter.trim()) return tree;
    const lowerFilter = filter.toLowerCase();

    function filterNode(node: TreeNode): TreeNode | null {
      if (node.type === 'file') {
        return node.name.toLowerCase().includes(lowerFilter) ? node : null;
      }
      // Directory: include if any child matches
      const filteredChildren = node.children
        .map(filterNode)
        .filter((n): n is TreeNode => n !== null);
      if (filteredChildren.length === 0) return null;
      return { ...node, children: filteredChildren };
    }

    return tree.map(filterNode).filter((n): n is TreeNode => n !== null);
  }, [tree, filter]);

  // When filter is active, auto-expand all directories to show matches
  const effectiveExpandedDirs = useMemo(() => {
    if (!filter.trim()) return expandedDirs;
    const allDirs = new Set<string>();
    function collectDirs(nodes: TreeNode[]) {
      for (const node of nodes) {
        if (node.type === 'directory') {
          allDirs.add(node.path);
          collectDirs(node.children);
        }
      }
    }
    collectDirs(filteredTree);
    return allDirs;
  }, [filter, expandedDirs, filteredTree]);

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-chatroom-border shrink-0">
        <div className="flex-1 flex items-center gap-1.5 bg-chatroom-bg-hover/50 rounded-none px-2 py-1">
          <Search className="h-3 w-3 text-chatroom-text-muted shrink-0" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter files..."
            className="flex-1 bg-transparent text-xs text-chatroom-text-primary placeholder:text-chatroom-text-muted outline-none min-w-0"
          />
        </div>
        <button
          onClick={handleCollapseAll}
          className="text-chatroom-text-muted hover:text-chatroom-text-primary p-1 shrink-0"
          title="Collapse all folders"
        >
          <ChevronsDownUp className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* Tree */}
      <div className="overflow-y-auto flex-1 py-1">
        {filteredTree.length === 0 && filter.trim() ? (
          <div className="px-3 py-4 text-center">
            <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              NO MATCHING FILES
            </span>
          </div>
        ) : (
          filteredTree.map((node) => (
            <TreeItem
              key={node.path}
              node={node}
              depth={0}
              selectedPath={selectedPath}
              expandedDirs={effectiveExpandedDirs}
              onToggleDir={handleToggleDir}
              onSelectFile={onSelectFile}
            />
          ))
        )}
      </div>
    </div>
  );
});

// ─── File Content Panel ─────────────────────────────────────────────────────

const FileContentPanel = memo(function FileContentPanel({
  filePath,
  contentResult,
  isBinary,
  viewMode,
  copyContentLabel,
  canCopyContent,
  onCopied,
  onCopyError,
  onHeaderContextMenu,
}: {
  filePath: string | null;
  contentResult: FileContentResult | null | undefined;
  isBinary: boolean;
  viewMode: FileViewMode;
  copyContentLabel: string;
  canCopyContent: boolean;
  onCopied: (info: CopySucceededInfo) => void;
  onCopyError: (message: string) => void;
  /** Right-click on the action bar only; the body keeps native text selection. */
  onHeaderContextMenu?: (event: React.MouseEvent) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  useContainedSelectAll(contentRef);
  const { peekHighlightForFile } = usePendingFileHighlight();
  const fileHighlight = filePath ? peekHighlightForFile(filePath) : null;
  const { copied, markCopied } = useCopiedIndicator();

  const handleCopyContent = useCallback(() => {
    if (!contentResult?.content || !canCopyContent) return;
    const truncated = contentResult.truncated;
    void copyFileContentToClipboard(contentResult.content).then((result) => {
      if (result.ok) {
        markCopied();
        onCopied({ truncated });
      } else {
        onCopyError(result.message);
      }
    });
  }, [contentResult, canCopyContent, markCopied, onCopied, onCopyError]);

  if (!filePath) {
    return (
      <div className="flex h-full items-center justify-center">
        <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-muted">
          SELECT A FILE TO PREVIEW
        </span>
      </div>
    );
  }

  if (isBinary) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-muted">
          FILE FORMAT UNSUPPORTED
        </span>
        <span className="text-[10px] font-mono text-chatroom-text-muted">{filePath}</span>
      </div>
    );
  }

  if (contentResult === undefined) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-chatroom-text-muted" />
      </div>
    );
  }

  if (contentResult === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-muted">
          FILE NOT FOUND
        </span>
      </div>
    );
  }

  const showToolbar = !isBinary;

  return (
    <div className="flex flex-col min-h-0 h-full">
      {showToolbar && (
        <FileContentActionBar
          copyLabel={copyContentLabel}
          onCopy={handleCopyContent}
          copied={copied}
          disabled={!canCopyContent}
          onContextMenu={onHeaderContextMenu}
        />
      )}
      <div
        ref={contentRef}
        tabIndex={-1}
        onMouseDown={() => contentRef.current?.focus({ preventScroll: true })}
        className="flex flex-1 overflow-auto min-h-0 select-text outline-none"
      >
        {fileHighlight ? (
          <span
            data-testid="file-preview-pending-highlight"
            data-start-line={fileHighlight.startLine}
            data-end-line={fileHighlight.endLine}
            className="sr-only"
          />
        ) : null}
        {viewMode === 'preview' && filePath && isMarkdownFile(filePath) ? (
          /* Rendered markdown preview */
          <RichTextBodyRegion
            label={RICH_TEXT_BODY_LABELS.filePreview}
            className="flex-1 p-6 overflow-auto"
          >
            <WorkspaceFileLinkProvider baseFilePath={filePath}>
              <MarkdownRenderer content={contentResult.content} />
            </WorkspaceFileLinkProvider>
          </RichTextBodyRegion>
        ) : viewMode === 'table' && filePath && isCsvFile(filePath) ? (
          /* CSV table view */
          <div className="flex-1 p-4 overflow-auto">
            <CsvTableRenderer content={contentResult.content} />
          </div>
        ) : (
          /* Raw source with line numbers */
          <SyntaxHighlighter
            code={contentResult.content}
            path={filePath}
            lineNumbers
            className="text-[13px] leading-relaxed [&>pre]:p-4 [&>pre]:text-[13px] [&>pre]:leading-relaxed [&>pre]:font-mono [&>pre]:text-chatroom-text-primary [&>pre]:whitespace-pre [&>pre]:overflow-x-auto [&_code]:font-mono flex-1 overflow-auto block"
          />
        )}
      </div>
    </div>
  );
});

// ─── Main Component ─────────────────────────────────────────────────────────

export const FilePreviewDialog = memo(function FilePreviewDialog({
  filePath,
  machineId,
  workingDir,
  onClose,
  files,
  onSelectFile,
  onOpenInExplorer,
  onOpenFileOnRemote,
  onRevealFile,
  openOnRemoteFeedback,
}: FilePreviewDialogProps) {
  // While the file selector picker is open, suppress the preview so a
  // previously selected file does not sit behind the picker.
  const fileSelectorOpen = useSyncExternalStore(
    subscribeActiveContextManagedDialog,
    getFileSelectorOpen,
    () => false
  );
  const effectiveFilePath = fileSelectorOpen ? null : filePath;

  const isOpen = !!effectiveFilePath;

  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [viewMode, setViewMode] = useState<FileViewMode>(() =>
    getDefaultViewMode(effectiveFilePath ?? '')
  );
  const {
    feedback: copyFeedback,
    showCopyError,
    showError: showDownloadError,
    copySucceeded,
    clear: clearCopyFeedback,
  } = useCopyOwnedFeedback();

  // Reset view mode and copy feedback when the previewed file changes.
  useEffect(() => {
    setViewMode(getDefaultViewMode(effectiveFilePath ?? ''));
    clearCopyFeedback();
  }, [effectiveFilePath, clearCopyFeedback]);

  const isMarkdown = effectiveFilePath ? isMarkdownFile(effectiveFilePath) : false;
  const isCsv = effectiveFilePath ? isCsvFile(effectiveFilePath) : false;
  const hasToggle = isMarkdown || isCsv;

  const contentResult = useRequestWorkspaceFileContent({
    machineId: machineId ?? '',
    workingDir: workingDir ?? '',
    filePath: effectiveFilePath ?? '',
    enabled: !!(machineId && workingDir && effectiveFilePath),
  });

  const isBinary = effectiveFilePath ? isBinaryFile(effectiveFilePath) : false;
  const canCopyContent = contentResult != null && !isBinary;
  const copyContentLabel = isMarkdown ? 'Copy as Markdown' : 'Copy File Content';

  const contentStatus: WorkspaceFileContentStatus =
    contentResult === undefined ? 'loading' : contentResult === null ? 'not-found' : 'ready';

  const previewMenuArgs: FilePreviewMenuArgs = useMemo(
    () => ({
      relativePath: effectiveFilePath ?? '',
      workingDir,
      content: contentResult?.content ?? null,
      contentStatus,
      contentTruncated: contentResult?.truncated,
      contentDisabled: !canCopyContent,
      fileContentLabel: copyContentLabel,
      triggerVariant: 'more',
      onOpenInExplorer: onOpenInExplorer
        ? () => {
            onOpenInExplorer(effectiveFilePath ?? '');
            onClose();
          }
        : undefined,
      onOpenFileOnRemote: onOpenFileOnRemote
        ? () => void onOpenFileOnRemote(effectiveFilePath ?? '')
        : undefined,
      onRevealFile: onRevealFile ? () => onRevealFile(effectiveFilePath ?? '') : undefined,
      onCopyError: showCopyError,
      onCopied: copySucceeded,
      onDownloadStart: clearCopyFeedback,
      onDownloadError: showDownloadError,
    }),
    [
      effectiveFilePath,
      workingDir,
      contentResult,
      contentStatus,
      canCopyContent,
      copyContentLabel,
      onOpenInExplorer,
      onClose,
      onOpenFileOnRemote,
      onRevealFile,
      showCopyError,
      copySucceeded,
      clearCopyFeedback,
      showDownloadError,
    ]
  );

  const previewMenuProps = useMemo(
    () => buildFilePreviewMenuProps(previewMenuArgs),
    [previewMenuArgs]
  );

  // The live menu state is the same definition the `...` menu renders, so the header
  // right-click cannot drift from it while content resolves.
  const getPreviewMenuContentState = useCallback(() => previewMenuProps.state, [previewMenuProps]);

  const { openAtPointer, contextMenu } = useWorkspaceFileContextMenu(getPreviewMenuContentState);

  // Close mobile tree when selecting a file
  const handleMobileSelectFile = useCallback(
    (path: string) => {
      onSelectFile(path);
      setMobileTreeOpen(false);
    },
    [onSelectFile]
  );

  return (
    <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-[96vw]" className="sm:!h-[92vh]">
      {/* Left Panel: File Tree (desktop) */}
      <FixedModalSidebar className="w-64 hidden sm:flex">
        <FixedModalHeader>
          <FixedModalTitle>Files</FixedModalTitle>
        </FixedModalHeader>
        <div className="flex-1 overflow-y-auto">
          <FileTreeSidebar
            files={files}
            selectedPath={effectiveFilePath}
            onSelectFile={onSelectFile}
          />
        </div>
      </FixedModalSidebar>

      {/* Right Panel: File Content */}
      <FixedModalContent>
        <FixedModalHeader onClose={onClose} className="py-2">
          <div className="flex items-center gap-2 min-w-0 w-full">
            <button
              type="button"
              aria-label="Browse files"
              onClick={() => setMobileTreeOpen((prev) => !prev)}
              className="sm:hidden text-chatroom-text-muted hover:text-chatroom-text-primary min-w-8 min-h-8 flex items-center justify-center shrink-0 rounded-none"
              title="Browse files"
            >
              <Menu className="h-4 w-4" />
            </button>
            {effectiveFilePath && (
              <FileTypeIcon
                path={effectiveFilePath}
                className="h-4 w-4 shrink-0 text-chatroom-text-muted"
              />
            )}
            <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted font-mono truncate min-w-0">
              {effectiveFilePath}
            </span>
            {effectiveFilePath && <FileCopyActionsMenu {...previewMenuArgs} />}
            {contentResult?.truncated && (
              <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-status-warning shrink-0">
                TRUNCATED
              </span>
            )}
            {hasToggle && (
              <button
                type="button"
                aria-label={
                  viewMode === 'source'
                    ? isMarkdown
                      ? 'Preview markdown'
                      : 'View as table'
                    : 'Show source'
                }
                onClick={() =>
                  setViewMode((prev) =>
                    prev === 'source' ? getDefaultViewMode(effectiveFilePath ?? '') : 'source'
                  )
                }
                className={`min-w-8 min-h-8 flex items-center justify-center shrink-0 transition-colors rounded-none ${
                  viewMode !== 'source'
                    ? 'text-chatroom-accent'
                    : 'text-chatroom-text-muted hover:text-chatroom-text-primary'
                }`}
                title={
                  viewMode === 'source'
                    ? isMarkdown
                      ? 'Preview markdown'
                      : 'View as table'
                    : 'Show source'
                }
              >
                {viewMode === 'source' ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <Code2 className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>
        </FixedModalHeader>
        <InlineFeedback
          feedback={openOnRemoteFeedback ?? null}
          data-testid="file-preview-open-on-remote-feedback"
          className="mx-4 mt-2 shrink-0"
        />
        <div className="flex-1 flex min-h-0 relative">
          {/* Mobile file tree overlay */}
          {mobileTreeOpen && (
            <div className="sm:hidden absolute inset-0 z-10 bg-chatroom-bg-primary border-r border-chatroom-border overflow-y-auto">
              <div className="flex items-center justify-between px-3 py-2 border-b border-chatroom-border">
                <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-primary">
                  Files
                </span>
                <button
                  type="button"
                  onClick={() => setMobileTreeOpen(false)}
                  className="text-chatroom-text-muted hover:text-chatroom-text-primary min-w-8 min-h-8 flex items-center justify-center rounded-none"
                  aria-label="Close file list"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <FileTreeSidebar
                files={files}
                selectedPath={effectiveFilePath}
                onSelectFile={handleMobileSelectFile}
              />
            </div>
          )}
          <FixedModalBody>
            <FileContentPanel
              filePath={effectiveFilePath}
              contentResult={contentResult}
              isBinary={isBinary}
              viewMode={viewMode}
              copyContentLabel={copyContentLabel}
              canCopyContent={canCopyContent}
              onCopied={copySucceeded}
              onCopyError={showCopyError}
              onHeaderContextMenu={
                isMarkdown ? (event) => openAtPointer(event, previewMenuProps) : undefined
              }
            />
          </FixedModalBody>
        </div>
        <InlineFeedback
          feedback={copyFeedback}
          onDismiss={clearCopyFeedback}
          data-testid="file-preview-feedback"
          className="mx-4 mb-2 shrink-0"
        />
        {contextMenu}
      </FixedModalContent>
    </FixedModal>
  );
});
