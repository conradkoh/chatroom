'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  codeSketchContentChars,
  codeSketchFiles,
  validateCodeSketchName,
} from '@workspace/shared/domain/codesketch';
import { AlertTriangle, ArrowLeft, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { CodeSketchCodeEditor } from './CodeSketchCodeEditor';
import { CodeSketchFileTree } from './CodeSketchFileTree';
import {
  addEntry,
  deleteEntry,
  isPathInside,
  joinEntryPath,
  parseCreatePathSegments,
  remapSelectionAfterRename,
  renamedEntryPath,
  renameEntry,
  type CodeSketchTreeError,
} from './codesketchTree';
import { useCodeSketchDraft, type CodeSketchSaveState } from './useCodeSketchDraft';
import { useCodeSketchNameEditor } from './useCodeSketchNameEditor';

import {
  inlineEditableTitleDisplayClassName,
  inlineEditableTitleInputClassName,
} from '@/components/inline-editable-title/inline-editable-title-styles';
import { InlineEditableTitle } from '@/components/inline-editable-title/InlineEditableTitle';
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
import { cn } from '@/lib/utils';

const sketchNameDisplayClassName = cn(
  inlineEditableTitleDisplayClassName,
  'text-xs leading-4 normal-case min-w-0'
);
const sketchNameInputClassName = cn(
  inlineEditableTitleInputClassName,
  'text-xs leading-4 normal-case placeholder:normal-case w-full min-w-0'
);

/** Draft passed to the attach callback when the user attaches a codesketch. */
export type CodeSketchAttachDraft = {
  id: Id<'chatroom_codesketchDrafts'>;
  name: string;
  fileCount: number;
  contentChars: number;
};

/** Refusal text shown when the parent refuses an attach, on the editor and the draft list. */
export const codesketchAttachRefusalMessage =
  'This codesketch is already attached, or the attachment limit was reached.';

export type CodeSketchEditorProps = {
  draftId: Id<'chatroom_codesketchDrafts'>;
  onBack: () => void;
  onDismiss: () => void;
  onAttach: (draft: CodeSketchAttachDraft) => boolean;
  attachError?: string | null;
  registerRequestDismiss?: (requestDismiss: () => void) => void;
};

type DeleteTarget = { path: string; kind: 'file' | 'folder'; fileCountInside: number };

// fallow-ignore-next-line complexity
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
  // Set only by a successful file-create commit; cleared by the editor
  // instance that takes the one-time mount focus.
  const [pendingEditorFocusPath, setPendingEditorFocusPath] = useState<string | null>(null);
  const clearPendingEditorFocus = useCallback(() => setPendingEditorFocusPath(null), []);
  const [mobileScreen, setMobileScreen] = useState<'structure' | 'file'>('structure');
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);

  const entries = useMemo(() => draft?.entries ?? [], [draft]);
  const files = useMemo(() => codeSketchFiles(entries), [entries]);
  const fileCount = files.length;
  const contentChars = codeSketchContentChars(files);
  const sketchName = draft?.name ?? '';
  const nameValid = validateCodeSketchName(sketchName).ok;
  const {
    isEditing: isEditingName,
    editedName,
    setEditedName,
    isPending: isNamePending,
    nameError,
    isEditedNameInvalid,
    handleStartEdit,
    handleCancel,
    handleSave,
  } = useCodeSketchNameEditor({ name: sketchName, setName, flush });

  // Keep selection valid when entries change (rename/delete).
  useEffect(() => {
    if (selectedPath && !entries.some((e) => e.path === selectedPath)) {
      setSelectedPath(null);
    }
  }, [entries, selectedPath]);

  const selectedFile = files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

  const handleCreate = useCallback(
    (
      parentPath: string | null,
      kind: 'file' | 'folder',
      name: string
    ): CodeSketchTreeError | null => {
      const result = addEntry(entries, parentPath, kind, name);
      if (!result.ok) return result.error;
      setEntries(result.entries);
      if (kind === 'file') {
        const parsed = parseCreatePathSegments(name);
        const leafPath = parsed.ok ? parsed.segments.join('/') : name.trim();
        const newPath = joinEntryPath(parentPath, leafPath);
        setSelectedPath(newPath);
        setPendingEditorFocusPath(newPath);
        setMobileScreen('file');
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
      setSelectedPath(
        remapSelectionAfterRename(selectedPath, path, renamedEntryPath(path, newName))
      );
      return null;
    },
    [entries, setEntries, selectedPath]
  );

  const handleDeleteConfirm = () => {
    if (!deleteTarget) return;
    setEntries(deleteEntry(entries, deleteTarget.path));
    if (selectedPath && isPathInside(selectedPath, deleteTarget.path)) {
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

  const helpText = editorHelpText(saveState, nameValid, fileCount, status);

  const selectedFilePath = selectedFile?.path ?? null;
  const handleContentChange = useCallback(
    (value: string) => {
      if (!selectedFilePath) return;
      setEntries(
        entries.map((e) =>
          e.kind === 'file' && e.path === selectedFilePath ? { ...e, content: value } : e
        )
      );
    },
    [entries, selectedFilePath, setEntries]
  );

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

  // fallow-ignore-next-line complexity
  const requestDismiss = useCallback(async () => {
    const mustSaveFirst = saveState === 'pending' || saveState === 'saving';
    if (saveState !== 'error' && !mustSaveFirst) return onDismiss();
    if (mustSaveFirst && (await flush())) return onDismiss();
    setCloseConfirmOpen(true);
  }, [flush, onDismiss, saveState]);

  useEffect(() => {
    registerRequestDismiss?.(requestDismiss);
  }, [registerRequestDismiss, requestDismiss]);

  const footerFeedback: Feedback | null =
    saveState === 'error' && saveError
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
      <div className="flex min-h-[48px] shrink-0 items-center gap-3 border-b-2 border-chatroom-border px-4 pr-12">
        {status === 'ready' ? (
          <>
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 text-xs text-chatroom-text-secondary"
              onClick={onBack}
            >
              <ArrowLeft size={12} aria-hidden /> Back to drafts
            </button>
            <div className="flex min-w-0 relative flex-1 flex-col">
              <InlineEditableTitle
                value={sketchName}
                editedValue={editedName}
                onEditedValueChange={setEditedName}
                isEditing={isEditingName}
                onStartEdit={handleStartEdit}
                onCancel={handleCancel}
                onSave={() => void handleSave()}
                onKeyDown={(event) => {
                  // Keep Escape in the name input from reaching the dialog dismiss.
                  // Leave preventDefault alone so applyInlineEditableTitleKeyDown cancels the rename.
                  if (event.key === 'Escape') event.stopPropagation();
                }}
                isPending={isNamePending}
                isSaveDisabled={isEditedNameInvalid}
                placeholder="Enter name..."
                editButtonTitle="Edit codesketch name"
                saveButtonTitle="Save name"
                cancelButtonTitle="Cancel"
                inputAriaLabel="codesketch name"
                clickableDisplay
                inputSelection="caret-end"
                displayClassName={sketchNameDisplayClassName}
                inputClassName={sketchNameInputClassName}
                containerClassName="min-w-0"
              />
              {nameError ? (
                <span
                  role="alert"
                  className="absolute left-0 top-full z-10 w-full pointer-events-none bg-chatroom-bg-primary px-1 py-0.5 text-[11px] leading-4 text-chatroom-status-error"
                >
                  {nameError}
                </span>
              ) : null}
            </div>
            {!isEditingName ? (
              <span className="shrink-0 text-xs text-chatroom-text-muted">{saveLabel}</span>
            ) : null}
            <Button
              className="hidden h-9 lg:inline-flex"
              disabled={!canAttach}
              onClick={() => void handleAttach()}
            >
              {attachLabel}
            </Button>
          </>
        ) : (
          <>
            <span className="text-sm font-bold text-chatroom-text-primary">codesketch</span>
            <span className="text-xs text-chatroom-text-muted">
              {status === 'loading' ? 'Loading…' : ''}
            </span>
          </>
        )}
      </div>

      {/* Body */}
      {status === 'loading' ? (
        <div
          className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]"
          aria-label="Loading draft"
        >
          <div className="flex flex-col border-chatroom-border lg:border-r-2">
            <div className="flex h-10 shrink-0 items-center border-b border-chatroom-border px-2">
              <div className="h-3 w-20 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
            <div className="h-10 lg:h-6">
              <div className="mx-2 my-1 h-3 w-[60%] animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
            <div className="h-10 lg:h-6">
              <div className="mx-2 my-1 h-3 w-[80%] animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
            <div className="h-10 lg:h-6">
              <div className="mx-2 my-1 h-3 w-[45%] animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
            <div className="px-4 pt-4 lg:hidden">
              <LoadingTextBars />
            </div>
          </div>
          <div className="hidden px-4 pt-4 lg:block">
            <LoadingTextBars />
          </div>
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
                  key={selectedFile.path}
                  path={selectedFile.path}
                  value={selectedFile.content}
                  onChange={handleContentChange}
                  onFlushRequest={flush}
                  autoFocusOnMount={pendingEditorFocusPath === selectedFile.path}
                  onMountFocused={clearPendingEditorFocus}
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
                  <span className="min-w-0 flex-1 truncate text-xs text-chatroom-text-primary">
                    {mobileFilePath}
                  </span>
                </div>
                <CodeSketchCodeEditor
                  key={selectedFile.path}
                  path={selectedFile.path}
                  value={selectedFile.content}
                  onChange={handleContentChange}
                  onFlushRequest={flush}
                  autoFocusOnMount={pendingEditorFocusPath === selectedFile.path}
                  onMountFocused={clearPendingEditorFocus}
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
            <Button
              variant="outline"
              className="hidden h-9 lg:inline-flex"
              onClick={() => void requestDismiss()}
            >
              Close
            </Button>
            <Button
              className="h-9 lg:hidden"
              disabled={!canAttach}
              onClick={() => void handleAttach()}
            >
              {attachLabel}
            </Button>
          </>
        ) : null}
      </div>

      <DeleteEntryDialog
        target={deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
      />
      <CloseUnsavedDialog
        open={closeConfirmOpen}
        onOpenChange={setCloseConfirmOpen}
        onConfirmClose={() => {
          setCloseConfirmOpen(false);
          onDismiss();
        }}
      />
    </div>
  );
}

function LoadingTextBars() {
  return (
    <>
      <div className="mb-2 h-3 w-40 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
      <div className="mb-2 h-3 w-32 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
      <div className="mb-2 h-3 w-36 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
      <div className="mb-2 h-3 w-28 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
    </>
  );
}

// fallow-ignore-next-line complexity
function DeleteEntryDialog({
  target,
  onCancel,
  onConfirm,
}: {
  target: DeleteTarget | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!target) return null;
  const description =
    target.kind === 'folder'
      ? target.fileCountInside === 0
        ? 'This folder is empty. Deleting it removes the folder.'
        : `${target.fileCountInside} ${target.fileCountInside === 1 ? 'file' : 'files'} inside it will be removed from the draft.`
      : 'This file will be removed from the draft.';
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {target.kind === 'folder'
              ? `Delete folder "${target.path}"?`
              : `Delete "${target.path}"?`}
          </AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function CloseUnsavedDialog({
  open,
  onOpenChange,
  onConfirmClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirmClose: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Close with an unsaved change?</AlertDialogTitle>
          <AlertDialogDescription>
            The last save failed. Your edits stay in this draft on this device only until a save
            succeeds.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirmClose}>Close anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Footer guidance for the next blocking attach precondition, if any. */
// fallow-ignore-next-line complexity
function editorHelpText(
  saveState: CodeSketchSaveState,
  nameValid: boolean,
  fileCount: number,
  status: 'loading' | 'ready' | 'error'
): string | null {
  const blockers: readonly (readonly [boolean, string])[] = [
    [saveState === 'error', 'Fix the save error before you attach this codesketch.'],
    [
      status === 'ready' && !nameValid,
      'Enter a codesketch name before you attach this codesketch.',
    ],
    [status === 'ready' && fileCount === 0, 'Add at least one file to attach this codesketch.'],
  ];
  return blockers.find(([blocked]) => blocked)?.[1] ?? null;
}
