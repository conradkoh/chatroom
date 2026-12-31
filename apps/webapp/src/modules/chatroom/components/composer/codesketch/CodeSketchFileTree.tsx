'use client';

import type { CodeSketchEntry } from '@workspace/shared/domain/codesketch';
import {
  ChevronDown,
  ChevronRight,
  File,
  FilePlus2,
  Folder,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import {
  buildTreeRows,
  countFilesInside,
  joinEntryPath,
  nextUntitledName,
  parentPathOf,
  parseCreatePathSegments,
  renamedEntryPath,
  type CodeSketchTreeError,
} from './codesketchTree';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';

export type CodeSketchFileTreeProps = {
  entries: readonly CodeSketchEntry[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onCreate: (
    parentPath: string | null,
    kind: 'file' | 'folder',
    name: string
  ) => CodeSketchTreeError | null;
  onRename: (path: string, name: string) => CodeSketchTreeError | null;
  onDeleteRequest: (path: string, kind: 'file' | 'folder', fileCountInside: number) => void;
};

const ERROR_MESSAGES: Record<CodeSketchTreeError, string> = {
  empty_name: 'Enter a name.',
  duplicate_name: 'A file or folder with this name already exists here.',
  invalid_name: 'Use a valid file or folder name.',
};

/** Right-click target: a folder row, a file row, or empty tree space. */
type ContextMenuTarget =
  { kind: 'folder'; path: string } | { kind: 'file'; path: string } | { kind: 'empty' };

type ContextMenuState = { x: number; y: number; target: ContextMenuTarget };

/** Right-click menus are a desktop affordance; ignore coarse pointers. */
function hasFinePointer(): boolean {
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
  );
}

/** Where focus lands after an editing session ends or the menu closes. */
type ReturnFocusTarget =
  | { kind: 'tree' }
  | { kind: 'toolbar'; action: 'file' | 'folder' }
  | { kind: 'row-label'; path: string }
  | { kind: 'row-button'; path: string; ariaLabel: string };

type EditingState =
  | {
      type: 'rename';
      path: string;
      text: string;
      error: CodeSketchTreeError | null;
      returnFocus: ReturnFocusTarget;
    }
  | {
      type: 'create';
      parentPath: string | null;
      kind: 'file' | 'folder';
      text: string;
      error: CodeSketchTreeError | null;
      returnFocus: ReturnFocusTarget;
    };

// fallow-ignore-next-line complexity
export function CodeSketchFileTree({
  entries,
  selectedPath,
  onSelect,
  onCreate,
  onRename,
  onDeleteRequest,
}: CodeSketchFileTreeProps) {
  const rows = useMemo(() => buildTreeRows(entries), [entries]);
  const [editing, setEditing] = useState<EditingState | null>(null);
  // Bumped on every create so the name input remounts and re-selects.
  const [createSession, setCreateSession] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pendingFocus, setPendingFocus] = useState<ReturnFocusTarget | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const treeScrollRef = useRef<HTMLDivElement>(null);

  // Land focus once the editing row has been replaced by its commit result.
  // Two frames let the menu and dialog focus managers settle first; a
  // single frame loses to the dialog manager tick during menu dismissal.
  useEffect(() => {
    if (!pendingFocus) return;
    if (editing) {
      setPendingFocus(null);
      return;
    }
    const target = pendingFocus;
    let innerFrame = 0;
    const outerFrame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => {
        focusReturnFocusTarget(rootRef.current, treeScrollRef.current, target);
        setPendingFocus(null);
      });
    });
    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
    };
  }, [editing, pendingFocus]);

  const openContextMenu = (event: React.MouseEvent, target: ContextMenuTarget) => {
    if (!hasFinePointer()) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, target });
  };

  const runContextAction = (action: () => void) => () => {
    setContextMenu(null);
    action();
  };

  // All folders start expanded; collapsed holds toggled-closed folders.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const expanded = (path: string) => !collapsed.has(path);

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const visibleRows = rows.filter((row) => {
    let parent = row.parentPath;
    while (parent) {
      if (collapsed.has(parent)) return false;
      parent = parentPathOf(parent);
    }
    return true;
  });

  const startCreate = (
    parentPath: string | null,
    kind: 'file' | 'folder',
    returnFocus: ReturnFocusTarget = { kind: 'tree' }
  ) => {
    setCreateSession((session) => session + 1);
    setEditing({
      type: 'create',
      parentPath,
      kind,
      text: nextUntitledName(entries, parentPath, kind),
      error: null,
      returnFocus,
    });
    if (parentPath) {
      // Expand ancestors
      setCollapsed((prev) => {
        const next = new Set(prev);
        let ancestor: string | null = parentPath;
        while (ancestor) {
          next.delete(ancestor);
          ancestor = parentPathOf(ancestor);
        }
        return next;
      });
    }
  };

  const startRename = (path: string, name: string) => {
    setEditing({
      type: 'rename',
      path,
      text: name,
      error: null,
      returnFocus: { kind: 'row-label', path },
    });
  };

  const commitEditing = (source: 'enter' | 'blur') => {
    if (!editing) return;
    const committed = editing;
    const error = applyEditing(editing, onCreate, onRename);
    if (error) {
      setEditing({ ...committed, error });
      return;
    }
    setEditing(null);
    // File-create commits land in the editor; the editor owns that focus.
    setPendingFocus(source === 'enter' ? committedFocusTarget(committed) : null);
  };

  const cancelEditing = () => {
    if (!editing) return;
    setEditing(null);
    setPendingFocus(editing.returnFocus);
  };

  const createEditing = editing?.type === 'create' ? editing : null;
  const createDepth =
    createEditing?.parentPath === null || createEditing === null
      ? 0
      : (rows.find((row) => row.path === createEditing.parentPath)?.depth ?? 0) + 1;
  const renderCreateRow = () =>
    createEditing ? (
      <div
        data-codesketch-create-row
        className="flex min-h-10 items-center gap-1 px-2 lg:min-h-6"
        style={{ paddingLeft: `${8 + createDepth * 16}px` }}
      >
        <span className="w-3 shrink-0" />
        <div className="min-w-0 flex-1">
          <EditingInput
            key={createSession}
            label={createEditing.kind === 'file' ? 'New file name' : 'New folder name'}
            value={createEditing.text}
            error={createEditing.error}
            selectOnFocus
            onChange={(text) => setEditing({ ...createEditing, text })}
            onCommit={commitEditing}
            onCancel={cancelEditing}
          />
        </div>
      </div>
    ) : null;

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-1 flex-col"
      onContextMenu={(event) => openContextMenu(event, { kind: 'empty' })}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-chatroom-border px-2">
        <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
          Files
        </span>
        <Button
          variant="ghost"
          size="xs"
          data-codesketch-toolbar-action="file"
          onClick={() => startCreate(null, 'file', { kind: 'toolbar', action: 'file' })}
        >
          <FilePlus2 size={12} aria-hidden /> New file
        </Button>
        <Button
          variant="ghost"
          size="xs"
          data-codesketch-toolbar-action="folder"
          onClick={() => startCreate(null, 'folder', { kind: 'toolbar', action: 'folder' })}
        >
          <FolderPlus size={12} aria-hidden /> New folder
        </Button>
      </div>

      <div
        ref={treeScrollRef}
        role="tree"
        aria-label="codesketch files"
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {createEditing?.parentPath === null ? renderCreateRow() : null}
        {entries.length === 0 && !editing ? (
          <p className="px-2 py-3 text-xs text-chatroom-text-muted">No files yet.</p>
        ) : null}
        {/* fallow-ignore-next-line complexity */}
        {visibleRows.map((row) => {
          const isEditingThis = editing?.type === 'rename' && editing.path === row.path;
          const renameRange = renameSelection(row.name, row.kind);
          return (
            <Fragment key={row.path}>
              <div
                data-codesketch-tree-row={row.path}
                onContextMenu={(event) =>
                  openContextMenu(event, { kind: row.kind, path: row.path })
                }
                className={`${row.path === selectedPath ? 'group flex items-center gap-1 bg-chatroom-bg-hover px-2' : 'group flex items-center gap-1 px-2'} ${isEditingThis ? 'min-h-10 lg:min-h-6' : 'h-10 lg:h-6'}`}
                style={{ paddingLeft: `${8 + row.depth * 16}px` }}
              >
                {row.kind === 'folder' ? (
                  <button
                    type="button"
                    aria-label={`Toggle ${row.name}`}
                    onClick={() => toggle(row.path)}
                    className="shrink-0 text-chatroom-text-muted"
                  >
                    {expanded(row.path) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                ) : (
                  <span className="w-3 shrink-0" />
                )}
                {isEditingThis ? (
                  <div className="min-w-0 flex-1">
                    <EditingInput
                      label={`Rename ${row.name}`}
                      value={editing.text}
                      error={editing.error}
                      selectionRangeStart={renameRange[0]}
                      selectionRangeEnd={renameRange[1]}
                      onChange={(text) => setEditing({ ...editing, text })}
                      onCommit={commitEditing}
                      onCancel={cancelEditing}
                    />
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      data-codesketch-row-label=""
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      onClick={() => {
                        if (row.kind === 'folder') toggle(row.path);
                        else onSelect(row.path);
                      }}
                    >
                      {row.kind === 'folder' ? (
                        <Folder size={14} className="shrink-0 text-chatroom-text-muted" />
                      ) : (
                        <File size={14} className="shrink-0 text-chatroom-text-muted" />
                      )}
                      <span className="truncate text-xs text-chatroom-text-primary">
                        {row.name}
                      </span>
                    </button>
                    {/* Desktop hover actions */}
                    <span className="hidden shrink-0 items-center gap-0.5 group-hover:inline-flex focus-within:inline-flex lg:inline-flex lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Rename ${row.name}`}
                        onClick={() => startRename(row.path, row.name)}
                      >
                        <Pencil size={12} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Delete ${row.name}`}
                        onClick={() =>
                          onDeleteRequest(
                            row.path,
                            row.kind,
                            countFilesInside(entries, row.path, row.kind)
                          )
                        }
                      >
                        <Trash2 size={12} />
                      </Button>
                      {row.kind === 'folder' ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`New file in ${row.name}`}
                          title="New file"
                          onClick={() =>
                            startCreate(row.path, 'file', {
                              kind: 'row-button',
                              path: row.path,
                              ariaLabel: `New file in ${row.name}`,
                            })
                          }
                        >
                          <FilePlus2 size={12} />
                        </Button>
                      ) : null}
                    </span>
                    {/* Mobile / folder create menu */}
                    <span className="shrink-0 lg:hidden">
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          type="button"
                          aria-label={`More actions for ${row.name}`}
                          className="inline-flex h-6 w-6 items-center justify-center text-chatroom-text-muted hover:text-chatroom-text-primary"
                        >
                          <MoreHorizontal size={12} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {row.kind === 'folder' ? (
                            <>
                              <DropdownMenuItem
                                onClick={() =>
                                  startCreate(row.path, 'file', {
                                    kind: 'row-button',
                                    path: row.path,
                                    ariaLabel: `More actions for ${row.name}`,
                                  })
                                }
                              >
                                <FilePlus2 size={12} aria-hidden /> New file
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() =>
                                  startCreate(row.path, 'folder', {
                                    kind: 'row-button',
                                    path: row.path,
                                    ariaLabel: `More actions for ${row.name}`,
                                  })
                                }
                              >
                                <FolderPlus size={12} aria-hidden /> New folder
                              </DropdownMenuItem>
                            </>
                          ) : null}
                          <DropdownMenuItem onClick={() => startRename(row.path, row.name)}>
                            <Pencil size={12} aria-hidden /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              onDeleteRequest(
                                row.path,
                                row.kind,
                                countFilesInside(entries, row.path, row.kind)
                              )
                            }
                            className="text-chatroom-status-error"
                          >
                            <Trash2 size={12} aria-hidden /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </span>
                  </>
                )}
              </div>
              {createEditing?.parentPath === row.path ? renderCreateRow() : null}
            </Fragment>
          );
        })}
      </div>
      {contextMenu && typeof document !== 'undefined'
        ? createPortal(
            <FileTreeContextMenu
              state={contextMenu}
              treeFocusRef={treeScrollRef}
              // Fallback landing for dismissal; the menu final-focus step
              // above is the primary path in a real browser.
              onClose={() => {
                setContextMenu(null);
                setPendingFocus({ kind: 'tree' });
              }}
              onNewFile={runContextAction(() =>
                startCreate(
                  contextMenu.target.kind === 'empty' ? null : contextMenu.target.path,
                  'file',
                  { kind: 'tree' }
                )
              )}
              onNewFolder={runContextAction(() =>
                startCreate(
                  contextMenu.target.kind === 'empty' ? null : contextMenu.target.path,
                  'folder',
                  { kind: 'tree' }
                )
              )}
              onRename={runContextAction(() => {
                if (contextMenu.target.kind === 'empty') return;
                const path = contextMenu.target.path;
                startRename(path, path.split('/').pop() ?? path);
              })}
              onDelete={runContextAction(() => {
                if (contextMenu.target.kind === 'empty') return;
                onDeleteRequest(
                  contextMenu.target.path,
                  contextMenu.target.kind,
                  countFilesInside(entries, contextMenu.target.path, contextMenu.target.kind)
                );
              })}
            />,
            document.body
          )
        : null}
    </div>
  );
}

/** VSCode-style right-click menu, anchored at the pointer (desktop only). */
function FileTreeContextMenu({
  state,
  treeFocusRef,
  onClose,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
}: {
  state: ContextMenuState;
  treeFocusRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { target } = state;
  const showCreate = target.kind !== 'file';
  // Dismissal (Escape or click-outside) lands focus on the tree container
  // through the menu's own final-focus step; an item action leaves focus
  // to the editor or dialog that the action opens.
  const actionTakenRef = useRef(false);
  const withAction = (fn: () => void) => () => {
    actionTakenRef.current = true;
    fn();
  };
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger
        nativeButton={false}
        render={
          <span
            aria-hidden
            style={{
              position: 'fixed',
              left: state.x,
              top: state.y,
              width: 1,
              height: 1,
              pointerEvents: 'none',
            }}
          />
        }
      />
      <DropdownMenuContent
        finalFocus={() => (actionTakenRef.current ? false : treeFocusRef.current)}
      >
        {showCreate ? (
          <>
            <DropdownMenuItem onClick={withAction(onNewFile)}>
              <FilePlus2 size={12} aria-hidden /> New File
            </DropdownMenuItem>
            <DropdownMenuItem onClick={withAction(onNewFolder)}>
              <FolderPlus size={12} aria-hidden /> New Folder
            </DropdownMenuItem>
          </>
        ) : null}
        {target.kind !== 'empty' ? (
          <>
            <DropdownMenuItem onClick={withAction(onRename)}>
              <Pencil size={12} aria-hidden /> Rename
            </DropdownMenuItem>
            <DropdownMenuItem onClick={withAction(onDelete)} className="text-chatroom-status-error">
              <Trash2 size={12} aria-hidden /> Delete
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Focus target after an Enter commit; file creates belong to the editor. */
function committedFocusTarget(session: EditingState): ReturnFocusTarget | null {
  if (session.type === 'rename') {
    return { kind: 'row-label', path: renamedEntryPath(session.path, session.text) };
  }
  if (session.kind !== 'folder') return null;
  const parsed = parseCreatePathSegments(session.text);
  if (!parsed.ok) return null;
  return {
    kind: 'row-label',
    path: joinEntryPath(session.parentPath, parsed.segments.join('/')),
  };
}

/** The row element for one path inside this tree pane, if rendered. */
function treeRowElement(root: HTMLElement | null, path: string): HTMLElement | null {
  if (!root) return null;
  return (
    Array.from(root.querySelectorAll<HTMLElement>('[data-codesketch-tree-row]')).find(
      (node) => node.getAttribute('data-codesketch-tree-row') === path
    ) ?? null
  );
}

/** The label or invoke button inside one row for a return-focus target. */
function rowButtonElement(
  rowEl: HTMLElement | null,
  target:
    { kind: 'row-label'; path: string } | { kind: 'row-button'; path: string; ariaLabel: string }
): HTMLElement | null {
  if (!rowEl) return null;
  if (target.kind === 'row-label') {
    return rowEl.querySelector<HTMLElement>('[data-codesketch-row-label]');
  }
  return (
    Array.from(rowEl.querySelectorAll<HTMLElement>('button')).find(
      (button) => button.getAttribute('aria-label') === target.ariaLabel
    ) ?? null
  );
}

/** The toolbar button for one create action inside this tree pane. */
function toolbarButtonElement(
  root: HTMLElement | null,
  fallback: HTMLElement | null,
  action: 'file' | 'folder'
): HTMLElement | null {
  return (
    root?.querySelector<HTMLElement>(`[data-codesketch-toolbar-action="${action}"]`) ?? fallback
  );
}

/** Move focus to the recorded target inside this tree pane. */
function focusReturnFocusTarget(
  root: HTMLElement | null,
  tree: HTMLElement | null,
  target: ReturnFocusTarget
): void {
  if (target.kind === 'toolbar') {
    toolbarButtonElement(root, tree, target.action)?.focus();
    return;
  }
  const el =
    target.kind === 'tree' ? tree : rowButtonElement(treeRowElement(root, target.path), target);
  (el ?? tree)?.focus();
}

/** Run the pending create or rename; return its inline error, if any. */
function applyEditing(
  editing: EditingState,
  onCreate: CodeSketchFileTreeProps['onCreate'],
  onRename: CodeSketchFileTreeProps['onRename']
): CodeSketchTreeError | null {
  return editing.type === 'rename'
    ? onRename(editing.path, editing.text)
    : onCreate(editing.parentPath, editing.kind, editing.text);
}

function applyNameSelection(
  input: HTMLInputElement,
  rangeStart?: number,
  rangeEnd?: number,
  selectAll?: boolean
): void {
  if (rangeStart !== undefined && rangeEnd !== undefined) {
    input.setSelectionRange(rangeStart, rangeEnd);
    return;
  }
  if (selectAll) input.select();
}

function renameSelection(name: string, kind: 'file' | 'folder'): [number, number] {
  if (kind === 'folder') return [0, name.length];
  const dot = name.lastIndexOf('.');
  return [0, dot > 0 ? dot : name.length];
}

/**
 * Inline name editor for create and rename. Enter or blur commits;
 * Escape cancels and blocks the blur that follows unmount from committing.
 * Validation errors stay visible under the input. Rename callers pass a
 * selection range (file stem or full folder name); create selects all.
 */
function EditingInput({
  label,
  value,
  error,
  selectOnFocus = false,
  selectionRangeStart,
  selectionRangeEnd,
  onChange,
  onCommit,
  onCancel,
}: {
  label: string;
  value: string;
  error: CodeSketchTreeError | null;
  selectOnFocus?: boolean;
  selectionRangeStart?: number;
  selectionRangeEnd?: number;
  onChange: (text: string) => void;
  onCommit: (source: 'enter' | 'blur') => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);
  // Select on mount as well as on focus so every create invocation (the
  // input remounts per create session) starts with its text selected.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    applyNameSelection(input, selectionRangeStart, selectionRangeEnd, selectOnFocus);
  }, [selectOnFocus, selectionRangeStart, selectionRangeEnd]);
  return (
    <>
      <Input
        ref={inputRef}
        aria-label={label}
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit('enter');
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancelledRef.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (!cancelledRef.current) onCommit('blur');
        }}
        onFocus={(e) =>
          applyNameSelection(e.target, selectionRangeStart, selectionRangeEnd, selectOnFocus)
        }
        className="h-7 text-xs"
      />
      {error ? (
        <p role="alert" className="mt-1 text-[10px] leading-4 text-chatroom-status-error">
          {ERROR_MESSAGES[error]}
        </p>
      ) : null}
    </>
  );
}
