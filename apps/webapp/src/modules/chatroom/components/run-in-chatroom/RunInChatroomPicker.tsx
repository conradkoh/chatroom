'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  isEphemeralRunTargetPhase,
  type EphemeralRunTargetPhase,
} from '@workspace/backend/src/domain/entities/ephemeral-run';
import type { FunctionReturnType } from 'convex/server';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { ArrowRight, Check, Loader2, MessageSquarePlus, Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  RUN_CHILD_RUN_BUTTON,
  RUN_NEW_CHATROOM_BUTTON,
  RUN_PICKER_CANCEL_BUTTON,
} from './runInChatroomButtonStyles';
import { PICKER_COPY, runTargetPhaseWord } from './runInChatroomCopy';
import { EPHEMERAL_CHILD_FALLBACK_NAME } from '../ephemeral/ephemeralCopy';
import { ErrorBoundary } from '../ErrorBoundary';

import { InlineFeedback } from '@/components/inline-feedback';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

/** One child of the parent query, including the derived phase. */
type PickerChild = FunctionReturnType<typeof api.chatrooms.listEphemeralChildren>[number];

/** One selectable row: a runnable, unarchived ephemeral child. */
type RunTarget = {
  id: Id<'chatroom_rooms'>;
  name: string;
  phase: EphemeralRunTargetPhase;
};

/** What the picker knows about the child list: loading, ready, or failed. */
type ChildListSnapshot =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; targets: RunTarget[]; hasHiddenChildren: boolean };

/** The child list itself reports only `loading` or `ready`. The boundary reports `error`. */
type LoadedChildListSnapshot = Exclude<ChildListSnapshot, { status: 'error' }>;

/** Keep only runnable, unarchived children and flag the rows this hides. */
function toChildListSnapshot(children: PickerChild[] | undefined): LoadedChildListSnapshot {
  if (children === undefined) return { status: 'loading' };
  const targets = children.flatMap((child) =>
    child.archived || !isEphemeralRunTargetPhase(child.phase)
      ? []
      : [
          {
            // The child view names its id `chatroomId`, not `_id`.
            id: child.chatroomId,
            name: child.name || EPHEMERAL_CHILD_FALLBACK_NAME,
            phase: child.phase,
          },
        ]
  );
  return { status: 'ready', targets, hasHiddenChildren: targets.length < children.length };
}

/** Explain why the new-chatroom action is available or not. */
function newChatroomReason(hostConnected: boolean | undefined): string {
  if (hostConnected === undefined) return PICKER_COPY.newChatroomCheckingHost;
  return hostConnected ? PICKER_COPY.newChatroomBody : PICKER_COPY.newChatroomNoHost;
}

/** The note under a selected child: a ready child sends at once, a waiting child queues. */
const NOTE_BY_PHASE: Record<EphemeralRunTargetPhase, string> = {
  ready: PICKER_COPY.noteChildReady,
  preparing: PICKER_COPY.noteChildWaiting,
  starting: PICKER_COPY.noteChildWaiting,
};

/** The muted footer note. An alert replaces it, so the note is null while one shows. */
function footerNoteText({
  alert,
  selected,
  listReady,
}: {
  alert: boolean;
  selected: RunTarget | null;
  listReady: boolean;
}): string | null {
  if (alert) return null;
  if (selected !== null) return NOTE_BY_PHASE[selected.phase];
  return listReady ? PICKER_COPY.noSelectionHint : null;
}

interface RunInChatroomPickerProps {
  chatroomId: Id<'chatroom_rooms'>;
  selectedId: Id<'chatroom_rooms'> | null;
  onSelect: (chatroomId: Id<'chatroom_rooms'>) => void;
  onCancel: () => void;
  onRun: () => void;
  onCreate: () => void;
  creating: boolean;
  running: boolean;
  runError: string | null;
}

/** The picker body and footer: new-ephemeral primary action and explicit child runs. */
// fallow-ignore-next-line complexity
export function RunInChatroomPicker({
  chatroomId,
  selectedId,
  onSelect,
  onCancel,
  onRun,
  onCreate,
  creating,
  running,
  runError,
}: RunInChatroomPickerProps) {
  const host = useSessionQuery(api.ephemeralStarts.hasConnectedHost);
  const hostConnected = host?.connected;
  const busy = creating || running;
  const [listState, setListState] = useState<ChildListSnapshot>({ status: 'loading' });
  const [listRetryKey, setListRetryKey] = useState(0);
  const createRef = useRef<HTMLButtonElement>(null);
  const pickerBodyRef = useRef<HTMLDivElement>(null);
  const primaryFocusedRef = useRef(false);

  // The modal's focus trap picks the header Close first. Land inside the picker on
  // open, then move to the primary action as soon as the host check enables it.
  useEffect(() => {
    if (primaryFocusedRef.current) return;
    const target = hostConnected === true ? createRef.current : pickerBodyRef.current;
    if (target === null) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        target.focus();
        if (hostConnected === true) primaryFocusedRef.current = true;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [hostConnected]);

  const handleSnapshot = useCallback((snapshot: ChildListSnapshot) => setListState(snapshot), []);
  const retryList = useCallback(() => {
    setListState({ status: 'loading' });
    setListRetryKey((key) => key + 1);
  }, []);

  const targets = listState.status === 'ready' ? listState.targets : [];
  const selected = targets.find((target) => target.id === selectedId) ?? null;
  const selectedUnavailable =
    selectedId !== null && listState.status === 'ready' && selected === null;

  const createReason = newChatroomReason(hostConnected);
  const canCreate = hostConnected === true && !busy;

  const note = footerNoteText({
    alert: Boolean(runError) || selectedUnavailable,
    selected,
    listReady: listState.status === 'ready',
  });
  const canRunSelected = !busy && selected !== null && !selectedUnavailable;

  return (
    <>
      <div
        ref={pickerBodyRef}
        tabIndex={-1}
        data-slot="run-picker-body"
        className="flex min-h-0 flex-1 flex-col focus:outline-none"
      >
        <div className="shrink-0 px-4 pt-4 pb-3">
          <h3 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
            {PICKER_COPY.heading}
          </h3>
          <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.subline}</p>
        </div>

        <div className="shrink-0 px-4 pb-4">
          <button
            ref={createRef}
            type="button"
            data-testid="run-create-ephemeral"
            onClick={onCreate}
            disabled={!canCreate}
            className={RUN_NEW_CHATROOM_BUTTON}
          >
            {creating ? (
              <Loader2
                size={16}
                aria-hidden
                className="shrink-0 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <MessageSquarePlus size={16} aria-hidden className="shrink-0" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-bold uppercase tracking-wide">
                {creating ? PICKER_COPY.newChatroomStarting : PICKER_COPY.newChatroomLabel}
              </span>
              <span
                data-testid="run-create-reason"
                className="mt-0.5 block text-[10px] font-medium leading-snug"
              >
                {createReason}
              </span>
            </span>
            <ArrowRight size={16} aria-hidden className="shrink-0" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col border-t-2 border-chatroom-border-strong">
          <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2">
            <h4
              id="run-existing-heading"
              className={`${chatroomLabelClassName} text-chatroom-text-muted`}
            >
              {PICKER_COPY.existingHeading}
            </h4>
            {listState.status === 'ready' && listState.targets.length > 0 && (
              <span className="font-mono text-[10px] font-bold tabular-nums text-chatroom-text-muted">
                {listState.targets.length}
              </span>
            )}
          </div>

          <ErrorBoundary
            resetKey={String(listRetryKey)}
            fallback={<ChildListFallback onRetry={retryList} onSnapshot={handleSnapshot} />}
          >
            <ExistingChatroomList
              chatroomId={chatroomId}
              selectedId={selectedId}
              onSelect={onSelect}
              disabled={busy}
              onSnapshot={handleSnapshot}
            />
          </ErrorBoundary>

          {listState.status === 'ready' && listState.hasHiddenChildren && (
            <p
              data-testid="run-picker-hidden"
              className="shrink-0 border-t border-chatroom-border px-4 py-2 text-[10px] leading-snug text-chatroom-text-muted"
            >
              {PICKER_COPY.hiddenTargets}
            </p>
          )}
        </div>
      </div>

      <div
        data-testid="run-picker-footer"
        className="flex min-h-[84px] flex-shrink-0 flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4"
      >
        {runError ? (
          <p
            data-testid="run-error"
            role="alert"
            className="w-full text-xs text-chatroom-status-error"
          >
            {runError}
          </p>
        ) : selectedUnavailable ? (
          <p
            data-testid="run-unavailable"
            role="alert"
            className="w-full text-xs text-chatroom-status-error"
          >
            {PICKER_COPY.chatroomUnavailable}
          </p>
        ) : note !== null ? (
          <p
            id="run-selected-note"
            data-testid="run-target-note"
            className="w-full text-[10px] leading-snug text-chatroom-text-muted"
          >
            {note}
          </p>
        ) : null}
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={RUN_PICKER_CANCEL_BUTTON}
        >
          {PICKER_COPY.cancel}
        </button>
        <button
          type="button"
          data-testid="run-confirm"
          onClick={onRun}
          disabled={!canRunSelected}
          aria-describedby={
            note !== null && !runError && !selectedUnavailable ? 'run-selected-note' : undefined
          }
          className={`ml-auto ${RUN_CHILD_RUN_BUTTON}`}
        >
          {running ? (
            <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Play size={12} aria-hidden />
          )}
          {running ? PICKER_COPY.running : PICKER_COPY.runSelected}
        </button>
      </div>
    </>
  );
}

function ExistingChatroomList({
  chatroomId,
  selectedId,
  onSelect,
  disabled,
  onSnapshot,
}: {
  chatroomId: Id<'chatroom_rooms'>;
  selectedId: Id<'chatroom_rooms'> | null;
  onSelect: (chatroomId: Id<'chatroom_rooms'>) => void;
  disabled: boolean;
  onSnapshot: (snapshot: ChildListSnapshot) => void;
}) {
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, {
    parentChatroomId: chatroomId,
  });
  const snapshot = useMemo(() => toChildListSnapshot(children), [children]);
  useEffect(() => {
    onSnapshot(snapshot);
  }, [snapshot, onSnapshot]);

  if (snapshot.status === 'loading') return <PickerSkeletons />;

  if (snapshot.targets.length === 0) {
    return (
      <div data-testid="run-picker-empty" className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <p className="text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
          {PICKER_COPY.existingEmptyTitle}
        </p>
        <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.existingEmptyBody}</p>
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-labelledby="run-existing-heading"
      className="min-h-0 flex-1 overflow-y-auto"
    >
      {snapshot.targets.map((target) => (
        <RunTargetRow
          key={target.id}
          target={target}
          checked={target.id === selectedId}
          disabled={disabled}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

const PHASE_TEXT_CLASS: Record<EphemeralRunTargetPhase, string> = {
  ready: 'text-chatroom-status-success',
  preparing: 'text-chatroom-status-info',
  starting: 'text-chatroom-status-info',
};

function RunTargetRow({
  target,
  checked,
  disabled,
  onSelect,
}: {
  target: RunTarget;
  checked: boolean;
  disabled: boolean;
  onSelect: (chatroomId: Id<'chatroom_rooms'>) => void;
}) {
  return (
    <label
      data-testid="run-target-ephemeral"
      data-phase={target.phase}
      className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-l-2 border-chatroom-border border-l-transparent px-4 py-2.5 transition-colors hover:bg-chatroom-bg-hover has-[:checked]:border-l-chatroom-accent has-[:checked]:bg-chatroom-bg-hover has-[:focus-visible]:border-l-chatroom-accent has-[:focus-visible]:bg-chatroom-bg-hover has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:disabled]:hover:bg-transparent"
    >
      <input
        type="radio"
        className="peer sr-only"
        name="run-in-chatroom-target"
        value={target.id}
        checked={checked}
        disabled={disabled}
        onChange={() => onSelect(target.id)}
      />
      <span
        aria-hidden
        className="flex h-4 w-4 shrink-0 items-center justify-center border-2 border-chatroom-border-strong text-chatroom-text-on-accent peer-checked:border-chatroom-accent peer-checked:bg-chatroom-accent peer-focus-visible:border-chatroom-accent"
      >
        {checked && <Check size={10} />}
      </span>
      <span
        data-testid="run-target-name"
        className="min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary"
      >
        {target.name}
      </span>
      <span
        data-testid="run-target-phase"
        className={`shrink-0 text-[10px] font-bold uppercase tracking-wide ${PHASE_TEXT_CLASS[target.phase]}`}
      >
        {runTargetPhaseWord(target.phase)}
      </span>
    </label>
  );
}

function PickerSkeletons() {
  return (
    <div
      role="status"
      aria-label={PICKER_COPY.loadingLabel}
      aria-busy="true"
      data-testid="run-picker-loading"
      className="min-h-0 flex-1 overflow-hidden"
    >
      <div aria-hidden>
        {[38, 30, 44, 34].map((width, index) => (
          <div
            key={index}
            className="flex min-h-12 items-center gap-3 border-b border-chatroom-border px-4 py-2.5"
          >
            <div
              className="h-4 w-4 shrink-0 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none"
              style={{ animationDelay: `${index * 150}ms` }}
            />
            <div className="min-w-0 flex-1">
              <div
                className="h-3 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none"
                style={{ width: `${width}%`, animationDelay: `${index * 150}ms` }}
              />
            </div>
            <div
              className="h-2.5 w-10 shrink-0 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none"
              style={{ animationDelay: `${index * 150}ms` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function ChildListFallback({
  onRetry,
  onSnapshot,
}: {
  onRetry: () => void;
  onSnapshot: (snapshot: ChildListSnapshot) => void;
}) {
  useEffect(() => {
    onSnapshot({ status: 'error' });
  }, [onSnapshot]);
  return (
    <div data-testid="run-picker-error" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <InlineFeedback
        feedback={{
          id: 1,
          tone: 'error',
          title: PICKER_COPY.listErrorTitle,
          message: PICKER_COPY.listErrorBody,
        }}
      />
      <button type="button" onClick={onRetry} className={`mt-3 ${RUN_PICKER_CANCEL_BUTTON}`}>
        {PICKER_COPY.retry}
      </button>
    </div>
  );
}

/** Whole-picker boundary fallback: the heading stays and the user can retry or cancel. */
export function PickerFallback({
  onRetry,
  onCancel,
}: {
  onRetry: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <div data-slot="run-picker-body" className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-4 pt-4 pb-3">
          <h3 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
            {PICKER_COPY.heading}
          </h3>
          <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.subline}</p>
        </div>
        <div
          data-testid="run-picker-fallback-error"
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
        >
          <InlineFeedback
            feedback={{
              id: 1,
              tone: 'error',
              title: PICKER_COPY.pickerLoadErrorTitle,
              message: PICKER_COPY.pickerLoadErrorBody,
            }}
          />
          <button type="button" onClick={onRetry} className={`mt-3 ${RUN_PICKER_CANCEL_BUTTON}`}>
            {PICKER_COPY.retry}
          </button>
        </div>
      </div>
      <div className="flex min-h-[84px] flex-shrink-0 flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4">
        <button type="button" onClick={onCancel} className={RUN_PICKER_CANCEL_BUTTON}>
          {PICKER_COPY.cancel}
        </button>
      </div>
    </>
  );
}
