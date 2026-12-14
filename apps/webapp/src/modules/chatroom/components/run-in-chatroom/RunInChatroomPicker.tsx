'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  isEphemeralRunTargetPhase,
  type EphemeralRunTargetPhase,
} from '@workspace/backend/src/domain/entities/ephemeral-run';
import type { FunctionReturnType } from 'convex/server';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { ArrowRight, Check, Loader2, MessageSquarePlus } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';

import { RUN_PRIMARY_BUTTON, RUN_SECONDARY_BUTTON } from './runInChatroomButtonStyles';
import { PICKER_COPY, runTargetPhaseWord } from './runInChatroomCopy';
import { getChatroomDisplayName } from '../../viewModels/chatroomViewModel';
import { formatLastSeen } from '../AgentPanel/AgentStatusRow';
import { EPHEMERAL_CHILD_FALLBACK_NAME } from '../ephemeral/ephemeralCopy';

/** One row of the listing contract, so a backend field change cannot drift. */
type PickerChatroom = FunctionReturnType<typeof api.chatrooms.listByUser>[number];
/** One child of the parent query, including the derived phase. */
type PickerChild = FunctionReturnType<typeof api.chatrooms.listEphemeralChildren>[number];

/** The two kinds of run target the picker can show. */
export type RunTarget =
  | { kind: 'main'; id: Id<'chatroom_rooms'>; name: string; meta: string | null }
  | {
      kind: 'ephemeral';
      id: Id<'chatroom_rooms'>;
      name: string;
      phase: EphemeralRunTargetPhase;
    };

/**
 * Filter to the item's room plus its runnable children. Main first, children
 * newest first. Hidden children are counted so the footnote can state the rule.
 */
export function toRunTargets({
  listing,
  children,
  chatroomId,
}: {
  listing: PickerChatroom[] | undefined;
  children: PickerChild[] | undefined;
  chatroomId: Id<'chatroom_rooms'>;
}): { targets: RunTarget[]; hiddenChildCount: number } {
  const main = (listing ?? []).find(
    (chatroom) => chatroom._id === chatroomId && chatroom.status === 'active'
  );
  const all = children ?? [];
  const runnable = all.flatMap((child) => {
    const phase = child.phase;
    if (child.archived || !isEphemeralRunTargetPhase(phase)) return [];
    return [
      {
        kind: 'ephemeral' as const,
        // The child view names its id `chatroomId`, not `_id`.
        id: child.chatroomId,
        name: child.name || EPHEMERAL_CHILD_FALLBACK_NAME,
        phase,
      },
    ];
  });
  return {
    targets: [
      ...(main === undefined
        ? []
        : [
            {
              kind: 'main' as const,
              id: main._id,
              name: getChatroomDisplayName(main),
              meta:
                [
                  main.teamName,
                  main.lastActivityAt ? `last active ${formatLastSeen(main.lastActivityAt)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || null,
            },
          ]),
      ...runnable,
    ],
    hiddenChildCount: all.length - runnable.length,
  };
}

interface RunInChatroomPickerProps {
  /** The item's home chatroom: marked Current and preselected when listed. */
  chatroomId: Id<'chatroom_rooms'>;
  selectedId: Id<'chatroom_rooms'> | null;
  onSelect: (chatroomId: Id<'chatroom_rooms'>) => void;
  onCancel: () => void;
  onRun: () => void;
  onCreate: () => void;
  creating: boolean;
  /** A run mutation is in flight: confirm, create, cancel and close are unavailable. */
  running: boolean;
  runError: string | null;
}

/** The picker body and footer for the existing-chatroom and create paths. */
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
  const listing = useSessionQuery(api.chatrooms.listByUser);
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, {
    parentChatroomId: chatroomId,
  });
  const host = useSessionQuery(api.ephemeralStarts.hasConnectedHost);

  const isLoading = listing === undefined || children === undefined;
  const { targets, hiddenChildCount } = useMemo(
    () => toRunTargets({ listing, children, chatroomId }),
    [listing, children, chatroomId]
  );
  const hostConnected = host?.connected;
  const selected = targets.find((target) => target.id === selectedId) ?? null;
  const selectedUnavailable =
    selectedId !== null && !isLoading && !targets.some((target) => target.id === selectedId);

  // Preselect once, after both queries resolve: the main row, else the newest child.
  const preselected = useRef(false);
  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (preselected.current || isLoading) return;
    preselected.current = true;
    if (targets[0]) onSelect(targets[0].id);
  }, [isLoading, targets, onSelect]);

  const targetNote =
    selected === null
      ? null
      : selected.kind === 'main'
        ? PICKER_COPY.noteMain
        : selected.phase === 'ready'
          ? PICKER_COPY.noteChildReady
          : PICKER_COPY.noteChildWaiting;

  return (
    <>
      <div data-slot="run-picker-body" className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-4 pt-4 pb-3">
          <h3 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
            {PICKER_COPY.heading}
          </h3>
          <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.subline}</p>
        </div>

        {isLoading ? (
          <PickerSkeletons />
        ) : targets.length === 0 ? (
          <div data-testid="run-picker-empty" className="flex-1 px-4 py-6 text-center">
            <p className="text-sm font-bold text-chatroom-text-primary">{PICKER_COPY.emptyTitle}</p>
            <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.emptyBody}</p>
          </div>
        ) : (
          <div
            role="radiogroup"
            aria-label={PICKER_COPY.heading}
            className="flex-1 overflow-y-auto"
          >
            {targets.map((target) => (
              <RunTargetRow
                key={target.id}
                target={target}
                checked={target.id === selectedId}
                onSelect={onSelect}
              />
            ))}
          </div>
        )}

        {!isLoading && hiddenChildCount > 0 && (
          <p
            data-testid="run-picker-hidden"
            className="shrink-0 border-t border-chatroom-border px-4 py-2 text-[10px] leading-snug text-chatroom-text-muted"
          >
            {PICKER_COPY.hiddenTargets}
          </p>
        )}

        <button
          type="button"
          data-testid="run-create-ephemeral"
          onClick={onCreate}
          disabled={hostConnected !== true || creating || running}
          className="flex w-full shrink-0 items-start gap-3 border-t-2 border-chatroom-border px-4 py-3 text-left transition-colors hover:bg-chatroom-bg-hover disabled:cursor-not-allowed disabled:hover:bg-transparent"
        >
          <MessageSquarePlus size={14} className="mt-0.5 shrink-0 text-chatroom-text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
              {PICKER_COPY.createLabel}
            </span>
            <span className="mt-0.5 block text-[10px] leading-snug text-chatroom-text-muted">
              {hostConnected === undefined
                ? PICKER_COPY.createCheckingHost
                : hostConnected
                  ? PICKER_COPY.createBody
                  : PICKER_COPY.createNoHost}
            </span>
          </span>
          <ArrowRight size={14} className="mt-0.5 shrink-0 text-chatroom-text-muted" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4">
        {runError ? (
          <p data-testid="run-error" className="w-full text-xs text-chatroom-status-error">
            {runError}
          </p>
        ) : selectedUnavailable ? (
          <p data-testid="run-unavailable" className="w-full text-xs text-chatroom-status-error">
            {PICKER_COPY.chatroomUnavailable}
          </p>
        ) : targetNote !== null ? (
          <p
            data-testid="run-target-note"
            className="w-full text-[10px] leading-snug text-chatroom-text-muted"
          >
            {targetNote}
          </p>
        ) : null}
        <button
          type="button"
          onClick={onCancel}
          disabled={running}
          className={RUN_SECONDARY_BUTTON}
        >
          {PICKER_COPY.cancel}
        </button>
        <button
          type="button"
          data-testid="run-confirm"
          onClick={onRun}
          disabled={isLoading || !selectedId || selectedUnavailable || running}
          className={`ml-auto ${RUN_PRIMARY_BUTTON}`}
        >
          {running && <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />}
          {running ? PICKER_COPY.running : PICKER_COPY.confirm}
        </button>
      </div>
    </>
  );
}

/** One selectable target: radio mark, name, kind tag, meta or phase word. */
// fallow-ignore-next-line complexity
function RunTargetRow({
  target,
  checked,
  onSelect,
}: {
  target: RunTarget;
  checked: boolean;
  onSelect: (chatroomId: Id<'chatroom_rooms'>) => void;
}) {
  const isMainRow = target.kind === 'main';
  return (
    <label
      data-testid={target.kind === 'ephemeral' ? 'run-target-ephemeral' : undefined}
      data-kind={target.kind}
      className="flex min-h-12 cursor-pointer items-start gap-3 border-b border-l-2 border-chatroom-border border-l-transparent px-4 py-3 transition-colors hover:bg-chatroom-bg-hover has-[:checked]:bg-chatroom-bg-hover has-[:focus-visible]:border-l-chatroom-accent has-[:focus-visible]:bg-chatroom-bg-hover"
    >
      <input
        type="radio"
        className="peer sr-only"
        name="run-in-chatroom-target"
        value={target.id}
        checked={checked}
        onChange={() => onSelect(target.id)}
      />
      <span
        aria-hidden
        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border-2 border-chatroom-border-strong text-chatroom-bg-primary peer-checked:border-chatroom-accent peer-checked:bg-chatroom-accent peer-focus-visible:border-chatroom-accent"
      >
        {checked && <Check size={10} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
            {target.name}
          </span>
          {isMainRow && (
            <span
              data-testid="run-current-tag"
              className="shrink-0 border border-chatroom-border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-chatroom-text-secondary"
            >
              {PICKER_COPY.currentTag}
            </span>
          )}
          {!isMainRow && (
            <span className="shrink-0 border border-chatroom-border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-chatroom-text-secondary">
              {PICKER_COPY.ephemeralKindTag}
            </span>
          )}
        </span>
        {target.kind === 'main' ? (
          target.meta !== null && (
            <span className="mt-0.5 block truncate text-[10px] text-chatroom-text-muted">
              {target.meta}
            </span>
          )
        ) : (
          <span className="mt-0.5 block truncate text-[10px] uppercase tracking-wide text-chatroom-text-muted">
            {runTargetPhaseWord(target.phase)}
          </span>
        )}
      </span>
    </label>
  );
}

/** Four rows that mirror the loaded row: square, name bar and meta bar at varying widths. */
function PickerSkeletons() {
  return (
    <div
      role="status"
      aria-label="Loading chatrooms"
      aria-busy="true"
      data-testid="run-picker-loading"
      className="flex-1"
    >
      <div aria-hidden className="h-full">
        {[40, 32, 44, 36].map((width, index) => (
          <div
            key={index}
            className="flex min-h-12 items-start gap-3 border-b border-chatroom-border px-4 py-3"
          >
            <div className="mt-0.5 h-4 w-4 shrink-0 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div
                className="h-3 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none"
                style={{ width: `${width}%` }}
              />
              <div className="h-2.5 w-1/3 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Boundary fallback: the same body and footer shape, with retry and a disabled confirm. */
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
        <div data-testid="run-picker-error" role="alert" className="px-4 py-3">
          <p className="text-sm font-bold text-chatroom-text-primary">{PICKER_COPY.errorTitle}</p>
          <p className="mt-1 text-xs text-chatroom-text-muted">{PICKER_COPY.errorBody}</p>
          <button type="button" onClick={onRetry} className={`mt-3 ${RUN_SECONDARY_BUTTON}`}>
            {PICKER_COPY.retry}
          </button>
        </div>
        <div className="flex-1" />
        <div className="flex shrink-0 items-start gap-3 border-t-2 border-chatroom-border px-4 py-3 opacity-50">
          <MessageSquarePlus size={14} className="mt-0.5 shrink-0 text-chatroom-text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
              {PICKER_COPY.createLabel}
            </span>
            <span className="mt-0.5 block text-[10px] leading-snug text-chatroom-text-muted">
              {PICKER_COPY.createNoHost}
            </span>
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4">
        <button type="button" onClick={onCancel} className={RUN_SECONDARY_BUTTON}>
          {PICKER_COPY.cancel}
        </button>
        <button
          type="button"
          data-testid="run-confirm"
          disabled
          className={`ml-auto ${RUN_PRIMARY_BUTTON}`}
        >
          {PICKER_COPY.confirm}
        </button>
      </div>
    </>
  );
}
