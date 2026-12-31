'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { validateCodeSketchName } from '@workspace/shared/domain/codesketch';
import type { FunctionReturnType } from 'convex/server';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { FileCode2, FilePlus2, RotateCw } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { codesketchAttachRefusalMessage, type CodeSketchAttachDraft } from './CodeSketchEditor';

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
import { describeError } from '@/lib/errors';

export type CodeSketchDraftListProps = {
  onOpen: (draftId: DraftId) => void;
  onAttach: (draft: CodeSketchAttachDraft) => boolean;
  onAttached: () => void;
};

type DraftId = Id<'chatroom_codesketchDrafts'>;

// Derived from the listDrafts query projection so the row type cannot drift from the backend.
type DraftRow = FunctionReturnType<typeof api.codesketches.listDrafts>[number];

function formatUpdated(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type RowBusyAction = 'copy' | 'delete' | 'attach';
type RowBusy = { id: DraftId; action: RowBusyAction } | null;

// fallow-ignore-next-line complexity
export function CodeSketchDraftList({ onOpen, onAttach, onAttached }: CodeSketchDraftListProps) {
  const createDraft = useSessionMutation(api.codesketches.createDraft);
  const copyDraft = useSessionMutation(api.codesketches.copyDraft);
  const deleteDraft = useSessionMutation(api.codesketches.deleteDraft);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<RowBusy>(null);
  const [rowError, setRowError] = useState<{ id: DraftId; message: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DraftRow | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const listRootRef = useRef<HTMLDivElement>(null);

  const handleNew = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const result = await createDraft({});
      onOpen(result.draftId);
    } catch (error) {
      setCreateError(describeError(error, { fallback: 'Could not create a codesketch.' }).message);
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async (draft: DraftRow) => {
    setRowBusy({ id: draft._id, action: 'copy' });
    setRowError(null);
    try {
      const result = await copyDraft({ draftId: draft._id });
      onOpen(result.draftId);
    } catch (error) {
      setRowError({
        id: draft._id,
        message: describeError(error, { fallback: 'Could not copy this draft.' }).message,
      });
    } finally {
      setRowBusy(null);
    }
  };

  const handleAttach = (draft: DraftRow) => {
    // The parent attach call is synchronous, so flush the busy render first.
    // Without the flush, the busy label and cross-row disabled state never paint.
    flushSync(() => {
      setRowBusy({ id: draft._id, action: 'attach' });
      setRowError(null);
    });
    let ok = false;
    try {
      ok = onAttach({
        id: draft._id,
        name: draft.name.trim(),
        fileCount: draft.fileCount,
        contentChars: draft.contentChars,
      });
    } finally {
      flushSync(() => setRowBusy(null));
    }
    if (ok) {
      onAttached();
    } else {
      setRowError({ id: draft._id, message: codesketchAttachRefusalMessage });
      // The busy render disabled the focused button, which drops focus.
      // Restore focus to the same attach button after refusal.
      listRootRef.current
        ?.querySelector<HTMLButtonElement>(`[data-codesketch-attach="${draft._id}"]`)
        ?.focus();
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setRowBusy({ id: target._id, action: 'delete' });
    setRowError(null);
    try {
      await deleteDraft({ draftId: target._id });
    } catch (error) {
      setRowError({
        id: target._id,
        message: describeError(error, { fallback: 'Could not delete this draft.' }).message,
      });
    } finally {
      setRowBusy(null);
    }
  };

  return (
    <div ref={listRootRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-[48px] shrink-0 items-center justify-between border-b-2 border-chatroom-border px-4">
        <h2 className="text-sm font-bold text-chatroom-text-primary">Your codesketch drafts</h2>
      </div>
      <div className="shrink-0 px-4 py-2">
        <Button className="h-9" disabled={creating} onClick={handleNew}>
          <FilePlus2 size={14} aria-hidden /> {creating ? 'Creating…' : 'New codesketch'}
        </Button>
        {createError ? (
          <p role="alert" className="mt-2 text-xs text-chatroom-status-error">
            {createError}
          </p>
        ) : null}
      </div>

      <DraftListBody
        key={retryNonce}
        onRetry={() => setRetryNonce((n) => n + 1)}
        busyActionFor={(draftId) => (rowBusy?.id === draftId ? rowBusy.action : null)}
        errorFor={(draftId) => (rowError?.id === draftId ? rowError.message : null)}
        onOpen={onOpen}
        onCopy={(draft) => void handleCopy(draft)}
        onDeleteRequest={setDeleteTarget}
        onAttach={handleAttach}
        anyAttachBusy={rowBusy?.action === 'attach'}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget ? `Delete draft "${deleteTarget.name}"?` : 'Delete draft?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? deleteTarget.fileCount === 0
                  ? 'This draft has no files. Deleting it removes the draft. Sent messages keep their copy.'
                  : `This draft has ${deleteTarget.fileCount} ${deleteTarget.fileCount === 1 ? 'file' : 'files'} (${deleteTarget.contentChars} chars). Deleting it removes the draft. Sent messages keep their copy.`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// fallow-ignore-next-line complexity
function DraftListBody({
  onRetry,
  busyActionFor,
  errorFor,
  onOpen,
  onCopy,
  onDeleteRequest,
  onAttach,
  anyAttachBusy,
}: {
  onRetry: () => void;
  busyActionFor: (draftId: DraftId) => RowBusyAction | null;
  errorFor: (draftId: DraftId) => string | null;
  onOpen: (draftId: DraftId) => void;
  onCopy: (draft: DraftRow) => void;
  onDeleteRequest: (draft: DraftRow) => void;
  onAttach: (draft: DraftRow) => void;
  anyAttachBusy: boolean;
}) {
  let drafts: DraftRow[] | undefined;
  let queryError: unknown = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    drafts = useSessionQuery(api.codesketches.listDrafts);
  } catch (error) {
    queryError = error;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {queryError ? (
        <div className="flex flex-col items-center gap-2 p-8 text-center">
          <p className="text-sm text-chatroom-text-primary">
            Could not load your codesketch drafts.
          </p>
          <p role="alert" className="text-xs text-chatroom-status-error">
            {describeError(queryError, { fallback: 'Could not load your drafts.' }).message}
          </p>
          <Button variant="outline" size="xs" onClick={onRetry}>
            <RotateCw size={12} aria-hidden /> Retry
          </Button>
        </div>
      ) : drafts === undefined ? (
        <div aria-label="Loading drafts">
          {[0, 1, 2].map((i) => (
            <div key={i} className="min-h-12 border-b border-chatroom-border px-3 py-2">
              <div className="h-3 w-32 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
              <div className="mt-2 h-3 w-20 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      ) : drafts.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-8 text-center">
          <FileCode2 size={24} className="text-chatroom-text-muted" aria-hidden />
          <p className="text-sm text-chatroom-text-primary">No codesketch drafts yet.</p>
        </div>
      ) : (
        drafts.map((draft) => (
          <DraftRowView
            key={draft._id}
            draft={draft}
            busyAction={busyActionFor(draft._id)}
            error={errorFor(draft._id)}
            onOpen={() => onOpen(draft._id)}
            onCopy={() => onCopy(draft)}
            onDeleteRequest={() => onDeleteRequest(draft)}
            onAttach={() => onAttach(draft)}
            anyAttachBusy={anyAttachBusy}
          />
        ))
      )}
    </div>
  );
}

function DraftRowView({
  draft,
  busyAction,
  error,
  onOpen,
  onCopy,
  onDeleteRequest,
  onAttach,
  anyAttachBusy,
}: {
  draft: DraftRow;
  busyAction: RowBusyAction | null;
  error: string | null;
  onOpen: () => void;
  onCopy: () => void;
  onDeleteRequest: () => void;
  onAttach: () => void;
  anyAttachBusy: boolean;
}) {
  const busy = busyAction !== null;
  const attachDisabled = isAttachDisabled(draft, busy, anyAttachBusy);
  return (
    <div className="border-b border-chatroom-border">
      <button
        type="button"
        disabled={busy}
        onClick={onOpen}
        className="block w-full px-3 py-2 text-left cursor-pointer hover:bg-chatroom-bg-hover disabled:cursor-default"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm text-chatroom-text-primary">
            {draft.name}
          </span>
          <span className="shrink-0 rounded-none border border-chatroom-border bg-chatroom-bg-hover px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-chatroom-text-secondary uppercase">
            Draft
          </span>
          <span className="shrink-0 text-xs text-chatroom-text-muted">{draftMeta(draft)}</span>
        </span>
        <span className="block text-xs text-chatroom-text-muted">
          Updated {formatUpdated(draft.updatedAt)}
        </span>
      </button>
      <div className="px-3 pb-2">
        {error ? (
          <p role="alert" className="mt-1 text-xs text-chatroom-status-error">
            {error}
          </p>
        ) : null}
        <div className="mt-1 flex gap-1">
          <DraftRowButton disabled={attachDisabled} onPress={onAttach} attachDraftId={draft._id}>
            {attachButtonLabel(busyAction)}
          </DraftRowButton>
          <DraftRowButton disabled={busy} onPress={onOpen}>
            Open
          </DraftRowButton>
          <DraftRowButton disabled={busy} onPress={onCopy}>
            {busyAction === 'copy' ? 'Copying…' : 'Copy'}
          </DraftRowButton>
          <DraftRowButton
            disabled={busy}
            className="text-chatroom-status-error"
            onPress={onDeleteRequest}
          >
            {busyAction === 'delete' ? 'Deleting…' : 'Delete'}
          </DraftRowButton>
        </div>
      </div>
    </div>
  );
}

function isAttachDisabled(draft: DraftRow, busy: boolean, anyAttachBusy: boolean): boolean {
  return busy || anyAttachBusy || draft.fileCount === 0 || !validateCodeSketchName(draft.name).ok;
}

function attachButtonLabel(busyAction: RowBusyAction | null): string {
  return busyAction === 'attach' ? 'Attaching…' : 'Attach to chat';
}

function draftMeta(draft: DraftRow): string {
  const unit = draft.fileCount === 1 ? 'file' : 'files';
  return `${draft.fileCount} ${unit} · ${draft.contentChars} chars`;
}

/** Row actions stop propagation so they never trigger the whole-row open. */
function DraftRowButton({
  disabled,
  className,
  onPress,
  children,
  attachDraftId,
}: {
  disabled: boolean;
  className?: string;
  onPress: () => void;
  children: ReactNode;
  attachDraftId?: DraftId;
}) {
  return (
    <Button
      variant="ghost"
      size="xs"
      className={className}
      disabled={disabled}
      data-codesketch-attach={attachDraftId}
      onClick={(event) => {
        event.stopPropagation();
        onPress();
      }}
    >
      {children}
    </Button>
  );
}
