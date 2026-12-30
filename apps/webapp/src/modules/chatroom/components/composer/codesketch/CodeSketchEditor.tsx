'use client';

import { codeSketchFiles, validateCodeSketchName } from '@workspace/shared/domain/codesketch';
import { AlertTriangle, ArrowLeft, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { CodeSketchCodeEditor } from './CodeSketchCodeEditor';
import { CodeSketchFileTree } from './CodeSketchFileTree';
import {
  addEntry,
  deleteEntry,
  renameEntry,
  type CodeSketchTreeError,
} from './codesketchTree';
import { useCodeSketchDraft } from './useCodeSketchDraft';

import { InlineFeedback, type Feedback } from '@/components/inline-feedback';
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
import { Button } from '@/components/ui/button';

export type CodeSketchEditorProps = {
  draftId: string;
  onBack: () => void;
  onDismiss: () => void;
  onAttach: (draft: { id: string; name: string; fileCount: number; contentChars: number }) => boolean;
  attachError?: string | null;
  registerRequestDismiss?: (requestDismiss: () => void) => void;
};

type DeleteTarget = { path: string; kind: 'file' | 'folder'; fileCountInside: number };

export function CodeSketchEditor({
  draftId,
  onBack,
  onDismiss,
  onAttach,
  attachError,
  registerRequestDismiss,
}: CodeSketchEditorProps) {
  const {
    status,
    loadError,
    draft,
    saveState,
    saveError,
    setName,
    setEntries,
    retrySave,
    retryLoad,
    flush,
  } = useCodeSketchDraft(draftId);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [mobileScreen, setMobileScreen] = useState<'structure' | 'file'>('structure');
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);

  const entries = useMemo(() => draft?.entries ?? [], [draft]);
  const files = useMemo(() => codeSketchFiles(entries), [entries]);
  const fileCount = files.length;
  const contentChars = files.reduce((sum, f) => sum + f.content.length, 0);
  const sketchName = draft?.name ?? '';
  const nameValid = validateCodeSketchName(sketchName).ok;

  // Keep selection valid when entries change (rename/delete).
  useEffect(() => {
    if (selectedPath && !files.some((f) => f.path === selectedPath)) {
      // If a folder was renamed, selection may be stale; clear to first file when in file screen? Keep null.
      const stillExists = entries.some((e) => e.path === selectedPath);
      if (!stillExists) setSelectedPath(null);
    }
  }, [entries, files, selectedPath]);

  const selectedFile = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

  const handleCreate = useCallback(
    (parentPath: string | null, kind: 'file' | 'folder', name: string): CodeSketchTreeError | null => {
      const result = addEntry(entries, parentPath, kind, name);
      if (!result.ok) return result.error;
      setEntries(result.entries);
      if (kind === 'file') {
        const newPath = parentPath ? `${parentPath}/${name.trim()}` : name.trim();
        setSelectedPath(newPath);
      }
      return null;
    },
    [entries, setEntries]
  );

  const handleRename = useCallback(
    (path: string, newName: string): CodeSketchTreeError | null => {
      const result = renameEntry(entries, path, newName);
      if (!result.ok) return result.error;
      setEntries(result.entries);
      if (selectedPath === path) {
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null;
        setSelectedPath(parent ? `${parent}/${newName.trim()}` : newName.trim());
      } else if (selectedPath?.startsWith(path + '/')) {
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null;
        const newPath = parent ? `${parent}/${newName.trim()}` : newName.trim();
        setSelectedPath(newPath + selectedPath.slice(path.length));
      }
      return null;
    },
    [entries, setEntries, selectedPath]
  );

  const handleDeleteConfirm = () => {
    if (!deleteTarget) return;
    setEntries(deleteEntry(entries, deleteTarget.path));
    if (selectedPath === deleteTarget.path || selectedPath?.startsWith(deleteTarget.path + '/')) {
      setSelectedPath(null);
    }
    setMobileScreen('structure');
    setDeleteTarget(null);
  };

  const canAttach =
    status === 'ready' && fileCount > 0 && saveState !== 'error' && nameValid && !attaching;

  const saveLabel =
    saveState === 'pending' || saveState === 'saving'
      ? 'Saving…'
      : saveState === 'error'
        ? 'Could not save.'
        : saveState === 'saved'
          ? 'Saved'
          : '';

  const attachLabel = attaching ? 'Attaching…' : 'Attach to chat';

  const helpText = (() => {
    if (saveState === 'error') return 'Fix the save error before you attach this sketch.';
    if (!nameValid && status === 'ready') return 'Enter a sketch name before you attach this sketch.';
    if (fileCount === 0 && status === 'ready') return 'Add at least one file to attach this sketch.';
    return null;
  })();

  const handleContentChange = (value: string) => {
    const target = selectedFile;
    if (!target) return;
    setEntries(
      entries.map((e) =>
        e.kind === 'file' && e.path === target.path ? { ...e, content: value } : e
      )
    );
  };

  const handleAttach = async () => {
    if (!canAttach) return;
    setAttaching(true);
    try {
      const flushed = await flush();
      if (!flushed) return;
      const ok = onAttach({
        id: draftId,
        name: sketchName.trim(),
        fileCount,
        contentChars,
      });
      if (ok) onDismiss();
    } finally {
      setAttaching(false);
    }
  };

  const requestDismiss = useCallback(async () => {
    if (saveState === 'pending' || saveState === 'saving') {
      const ok = await flush();
      if (ok) onDismiss();
      else setCloseConfirmOpen(true);
      return;
    }
    if (saveState === 'error') {
      setCloseConfirmOpen(true);
      return;
    }
    onDismiss();
  }, [flush, onDismiss, saveState]);

  useEffect(() => {
    registerRequestDismiss?.(requestDismiss);
  }, [registerRequestDismiss, requestDismiss]);

  const footerFeedback: Feedback | null = saveState === 'error' && saveError
    ? { id: 1, tone: 'error', message: `Could not save. ${saveError}` }
    : attachError
      ? { id: 2, tone: 'error', message: attachError }
      : null;

  const treeProps = {
    entries,
    selectedPath: selectedFile?.path ?? null,
    onSelect: (path: string) => {
      setSelectedPath(path);
      setMobileScreen('file');
    },
    onCreate: handleCreate,
    onRename: handleRename,
    onDeleteRequest: (path: string, kind: 'file' | 'folder', fileCountInside: number) =>
      setDeleteTarget({ path, kind, fileCountInside }),
  };

  const mobileFilePath = selectedFile?.path ?? '';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex min-h-12 shrink-0 items-center gap-3 border-b-2 border-chatroom-border px-4 pr-12">
        {status === 'ready' ? (
          <>
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 text-xs text-chatroom-text-secondary lg:hidden"
              onClick={onBack}
            >
              <ArrowLeft size={12} aria-hidden /> Back to drafts
            </button>
            <input
              aria-label="Sketch name"
              value={sketchName}
              onChange={(e) => setName(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-sm font-bold text-chatroom-text-primary outline-none"
            />
            <span className="shrink-0 text-xs text-chatroom-text-muted">{saveLabel}</span>
            <Button className="hidden h-9 lg:inline-flex" disabled={!canAttach} onClick={() => void handleAttach()}>
              {attachLabel}
            </Button>
          </>
        ) : (
          <>
            <span className="text-sm font-bold text-chatroom-text-primary">Codesketch</span>
            <span className="text-xs text-chatroom-text-muted">{status === 'loading' ? 'Loading…' : ''}</span>
          </>
        )}
      </div>

      {/* Body */}
      {status === 'loading' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8" aria-label="Loading draft">
          <div className="h-3 w-40 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
          <div className="h-3 w-32 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
          <div className="h-3 w-36 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
        </div>
      ) : status === 'error' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <AlertTriangle size={24} className="text-chatroom-status-error" aria-hidden />
          <p className="text-sm text-chatroom-text-primary">Could not load this draft.</p>
          <p role="alert" className="text-xs text-chatroom-status-error">
            {loadError ?? 'Could not load this draft.'}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="xs" onClick={retryLoad}>
              <RotateCw size={12} aria-hidden /> Retry
            </Button>
            <Button variant="ghost" size="xs" onClick={onBack}>
              Back to list
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Desktop */}
          <div className="hidden min-h-0 flex-1 lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]">
            <aside className="flex min-h-0 flex-col border-r-2 border-chatroom-border">
              <CodeSketchFileTree {...treeProps} />
            </aside>
            <div className="flex min-h-0 min-w-0 flex-col">
              {selectedFile ? (
                <div className="border-b border-chatroom-border px-4 py-2 text-xs text-chatroom-text-secondary">
                  {selectedFile.path}
                </div>
              ) : null}
              {selectedFile ? (
                <CodeSketchCodeEditor
                  path={selectedFile.path}
                  value={selectedFile.content}
                  sketchFilePaths={files.map((f) => f.path)}
                  onChange={handleContentChange}
                />
              ) : (
                <div className="flex flex-1 items-center justify-center p-8 text-xs text-chatroom-text-muted">
                  Create a file to start writing code.
                </div>
              )}
            </div>
          </div>

          {/* Mobile */}
          <div className="flex min-h-0 flex-1 flex-col lg:hidden">
            {mobileScreen === 'structure' ? (
              <CodeSketchFileTree {...treeProps} />
            ) : selectedFile ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-12 shrink-0 items-center gap-3 border-b border-chatroom-border px-4">
                  <button
                    type="button"
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-chatroom-text-secondary"
                    onClick={() => setMobileScreen('structure')}
                  >
                    <ArrowLeft size={12} aria-hidden /> Files
                  </button>
                  <span className="min-w-0 flex-1 truncate text-xs text-chatroom-text-primary">{mobileFilePath}</span>
                  <span className="text-xs text-chatroom-text-muted">{saveLabel}</span>
                </div>
                <CodeSketchCodeEditor
                  path={selectedFile.path}
                  value={selectedFile.content}
                  sketchFilePaths={files.map((f) => f.path)}
                  onChange={handleContentChange}
                />
              </div>
            ) : (
              <CodeSketchFileTree {...treeProps} />
            )}
          </div>
        </>
      )}

      {/* Footer */}
      <div className="flex min-h-[60px] shrink-0 items-center gap-3 border-t-2 border-chatroom-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <InlineFeedback feedback={footerFeedback} variant="text" />
          {saveState === 'error' ? (
            <div className="mt-1 flex items-center gap-2">
              <Button variant="outline" size="xs" onClick={retrySave}>
                <RotateCw size={12} aria-hidden /> Retry
              </Button>
            </div>
          ) : null}
          {helpText ? (
            <p role="note" className="text-xs text-chatroom-text-muted">
              {helpText}
            </p>
          ) : null}
        </div>
        {status === 'ready' ? (
          <>
            <Button variant="outline" className="hidden h-9 lg:inline-flex" onClick={() => void requestDismiss()}>
              Close
            </Button>
            <Button className="h-9 lg:hidden" disabled={!canAttach} onClick={() => void handleAttach()}>
              {attachLabel}
            </Button>
          </>
        ) : null}
      </div>

      {/* Delete confirmation */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget?.kind === 'folder'
                ? `Delete folder "${deleteTarget.path}"?`
                : `Delete "${deleteTarget?.path ?? ''}"?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === 'folder'
                ? deleteTarget.fileCountInside === 0
                  ? 'This folder is empty. Deleting it removes the folder.'
                  : `${deleteTarget.fileCountInside} ${deleteTarget.fileCountInside === 1 ? 'file' : 'files'} inside it will be removed from the draft.`
                : 'This file will be removed from the draft.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteConfirm}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Close with unsaved change */}
      <AlertDialog open={closeConfirmOpen} onOpenChange={setCloseConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close with an unsaved change?</AlertDialogTitle>
            <AlertDialogDescription>
              The last save failed. Your edits stay in this draft on this device only until a save succeeds.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setCloseConfirmOpen(false);
                onDismiss();
              }}
            >
              Close anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

