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
import { useMemo, useState } from 'react';

import { buildTreeRows, countFilesInside, nextUntitledName, type CodeSketchTreeError } from './codesketchTree';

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
  onCreate: (parentPath: string | null, kind: 'file' | 'folder', name: string) => CodeSketchTreeError | null;
  onRename: (path: string, name: string) => CodeSketchTreeError | null;
  onDeleteRequest: (path: string, kind: 'file' | 'folder', fileCountInside: number) => void;
};

const ERROR_MESSAGES: Record<CodeSketchTreeError, string> = {
  empty_name: 'Enter a name.',
  duplicate_name: 'A file or folder with this name already exists here.',
  invalid_name: 'Use a valid file or folder name.',
};

type EditingState =
  | { type: 'rename'; path: string; text: string; error: CodeSketchTreeError | null }
  | { type: 'create'; parentPath: string | null; kind: 'file' | 'folder'; text: string; error: CodeSketchTreeError | null };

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
      const idx = parent.lastIndexOf('/');
      parent = idx === -1 ? null : parent.slice(0, idx);
    }
    return true;
  });

  const startCreate = (parentPath: string | null, kind: 'file' | 'folder') => {
    setEditing({
      type: 'create',
      parentPath,
      kind,
      text: nextUntitledName(entries, parentPath, kind),
      error: null,
    });
    if (parentPath) {
      // Expand ancestors
      setCollapsed((prev) => {
        const next = new Set(prev);
        let p: string | null = parentPath;
        while (p) {
          next.delete(p);
          const idx = p.lastIndexOf('/');
          p = idx === -1 ? null : p.slice(0, idx);
        }
        return next;
      });
    }
  };

  const commitEditing = () => {
    if (!editing) return;
    if (editing.type === 'rename') {
      const error = onRename(editing.path, editing.text);
      if (error) setEditing({ ...editing, error });
      else setEditing(null);
    } else {
      const error = onCreate(editing.parentPath, editing.kind, editing.text);
      if (error) setEditing({ ...editing, error });
      else setEditing(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-chatroom-border px-2">
        <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">Files</span>
        <Button variant="ghost" size="xs" onClick={() => startCreate(null, 'file')}>
          <FilePlus2 size={12} aria-hidden /> New file
        </Button>
        <Button variant="ghost" size="xs" onClick={() => startCreate(null, 'folder')}>
          <FolderPlus size={12} aria-hidden /> New folder
        </Button>
      </div>

      {editing?.type === 'create' ? (
        <div className="border-b border-chatroom-border px-2 py-1">
          <Input
            aria-label={editing.kind === 'file' ? 'New file name' : 'New folder name'}
            autoFocus
            value={editing.text}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEditing();
              if (e.key === 'Escape') setEditing(null);
            }}
            onBlur={() => {
              // Blur commits when valid; onCreate validates and returns error, input stays via editing state if error.
              // To avoid losing error on blur when invalid, only commit here and keep editing on error (commitEditing does).
              commitEditing();
            }}
            className="h-7 text-xs"
          />
          {editing.error ? (
            <p role="alert" className="mt-1 text-[10px] text-chatroom-status-error">
              {ERROR_MESSAGES[editing.error]}
            </p>
          ) : null}
        </div>
      ) : null}

      <div role="tree" aria-label="Sketch files" className="min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 && !editing ? (
          <p className="px-2 py-3 text-xs text-chatroom-text-muted">No files yet.</p>
        ) : null}
        {visibleRows.map((row) => {
          const isEditingThis = editing?.type === 'rename' && editing.path === row.path;
          return (
            <div
              key={row.path}
              className={
                row.path === selectedPath
                  ? 'group flex min-h-10 items-center gap-1 bg-chatroom-bg-hover px-2'
                  : 'group flex min-h-10 items-center gap-1 px-2'
              }
              style={{ paddingLeft: `${8 + row.depth * 16}px` }}
            >
              {row.kind === 'folder' ? (
                <button type="button" aria-label={`Toggle ${row.name}`} onClick={() => toggle(row.path)} className="shrink-0 text-chatroom-text-muted">
                  {expanded(row.path) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {isEditingThis ? (
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={`Rename ${row.name}`}
                    autoFocus
                    value={editing.text}
                    onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitEditing();
                      if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); }
                    }}
                    onBlur={() => commitEditing()}
                    onFocus={(e) => e.target.select()}
                    className="h-7 text-xs"
                  />
                  {editing.error ? (
                    <p role="alert" className="mt-0.5 text-[10px] text-chatroom-status-error">
                      {ERROR_MESSAGES[editing.error]}
                    </p>
                  ) : null}
                </div>
              ) : (
                <>
                  <button
                    type="button"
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
                    <span className="truncate text-xs text-chatroom-text-primary">{row.name}</span>
                  </button>
                  {/* Desktop hover actions */}
                  <span className="hidden shrink-0 items-center gap-0.5 group-hover:inline-flex focus-within:inline-flex lg:inline-flex lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Rename ${row.name}`}
                      onClick={() => setEditing({ type: 'rename', path: row.path, text: row.name, error: null })}
                    >
                      <Pencil size={12} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Delete ${row.name}`}
                      onClick={() => onDeleteRequest(row.path, row.kind, countFilesInside(entries, row.path, row.kind))}
                    >
                      <Trash2 size={12} />
                    </Button>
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
                            <DropdownMenuItem onClick={() => startCreate(row.path, 'file')}>
                              <FilePlus2 size={12} aria-hidden /> New file
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate(row.path, 'folder')}>
                              <FolderPlus size={12} aria-hidden /> New folder
                            </DropdownMenuItem>
                          </>
                        ) : null}
                        <DropdownMenuItem
                          onClick={() => setEditing({ type: 'rename', path: row.path, text: row.name, error: null })}
                        >
                          <Pencil size={12} aria-hidden /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onDeleteRequest(row.path, row.kind, countFilesInside(entries, row.path, row.kind))}
                          className="text-chatroom-status-error"
                        >
                          <Trash2 size={12} aria-hidden /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                  {/* Desktop folder create */}
                  {row.kind === 'folder' ? (
                    <span className="hidden shrink-0 items-center lg:inline-flex">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`New file in ${row.name}`}
                        title="New file"
                        onClick={() => startCreate(row.path, 'file')}
                      >
                        <FilePlus2 size={12} />
                      </Button>
                    </span>
                  ) : null}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

