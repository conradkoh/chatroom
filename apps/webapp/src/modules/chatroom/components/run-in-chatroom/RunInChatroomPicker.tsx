'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { ArrowRight, Check, MessageSquarePlus } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';

import { PICKER_COPY } from './runInChatroomCopy';
import { getChatroomDisplayName } from '../../viewModels/chatroomViewModel';
import { formatLastSeen } from '../AgentPanel/AgentStatusRow';

const PRIMARY_BUTTON =
  'flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-transparent bg-chatroom-accent text-chatroom-bg-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed';
const SECONDARY_BUTTON =
  'flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-chatroom-border text-chatroom-text-secondary hover:bg-chatroom-bg-hover hover:border-chatroom-border-strong hover:text-chatroom-text-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed';

interface PickerChatroom {
  _id: string;
  name?: string;
  teamName?: string;
  lastActivityAt?: number;
  status: string;
  type?: 'main' | 'ephemeral';
}

interface RunInChatroomPickerProps {
  /** The item's home chatroom: marked Current and preselected when listed. */
  chatroomId: Id<'chatroom_rooms'>;
  selectedId: string | null;
  onSelect: (chatroomId: string) => void;
  onCancel: () => void;
  onRun: () => void;
  onCreate: () => void;
  creating: boolean;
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
  runError,
}: RunInChatroomPickerProps) {
  const listing = useSessionQuery(api.chatrooms.listByUser);
  const host = useSessionQuery(api.ephemeralStarts.hasConnectedHost);

  const chatrooms = useMemo<PickerChatroom[]>(
    () =>
      (listing ?? []).filter(
        (chatroom) => chatroom.status === 'active' && chatroom.type !== 'ephemeral'
      ),
    [listing]
  );
  const isLoading = listing === undefined;
  const hostConnected = host?.connected;
  const selectedUnavailable =
    selectedId !== null && !isLoading && !chatrooms.some((chatroom) => chatroom._id === selectedId);

  // Preselect once: the home chatroom when it is listed, else the most recent row.
  const preselected = useRef(false);
  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (preselected.current || isLoading) return;
    preselected.current = true;
    const target = chatrooms.find((chatroom) => chatroom._id === chatroomId) ?? chatrooms[0];
    if (target) onSelect(target._id);
  }, [chatroomId, chatrooms, isLoading, onSelect]);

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
        ) : chatrooms.length === 0 ? (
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
            {chatrooms.map((chatroom) => (
              <ChatroomTargetRow
                key={chatroom._id}
                chatroom={chatroom}
                checked={chatroom._id === selectedId}
                isCurrent={chatroom._id === chatroomId}
                onSelect={onSelect}
              />
            ))}
          </div>
        )}

        <button
          type="button"
          data-testid="run-create-ephemeral"
          onClick={onCreate}
          disabled={hostConnected !== true || creating}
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
        {runError && (
          <p data-testid="run-error" className="w-full text-xs text-chatroom-status-error">
            {runError}
          </p>
        )}
        {selectedUnavailable && (
          <p data-testid="run-unavailable" className="w-full text-xs text-chatroom-status-error">
            {PICKER_COPY.chatroomUnavailable}
          </p>
        )}
        <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
          {PICKER_COPY.cancel}
        </button>
        <button
          type="button"
          data-testid="run-confirm"
          onClick={onRun}
          disabled={isLoading || !selectedId || selectedUnavailable}
          className={`ml-auto ${PRIMARY_BUTTON}`}
        >
          {PICKER_COPY.confirm}
        </button>
      </div>
    </>
  );
}

/** One selectable main chatroom: radio mark, name, current tag, team and last activity. */
// fallow-ignore-next-line complexity
function ChatroomTargetRow({
  chatroom,
  checked,
  isCurrent,
  onSelect,
}: {
  chatroom: PickerChatroom;
  checked: boolean;
  isCurrent: boolean;
  onSelect: (chatroomId: string) => void;
}) {
  const meta = [
    chatroom.teamName,
    chatroom.lastActivityAt ? `last active ${formatLastSeen(chatroom.lastActivityAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <label className="flex min-h-12 cursor-pointer items-start gap-3 border-b border-chatroom-border px-4 py-3 transition-colors hover:bg-chatroom-bg-hover has-[:checked]:bg-chatroom-bg-hover">
      <input
        type="radio"
        className="peer sr-only"
        name="run-in-chatroom-target"
        value={chatroom._id}
        checked={checked}
        onChange={() => onSelect(chatroom._id)}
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
            {getChatroomDisplayName(chatroom)}
          </span>
          {isCurrent && (
            <span
              data-testid="run-current-tag"
              className="shrink-0 border border-chatroom-border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-chatroom-text-secondary"
            >
              {PICKER_COPY.currentTag}
            </span>
          )}
        </span>
        {meta && (
          <span className="mt-0.5 block truncate text-[10px] text-chatroom-text-muted">{meta}</span>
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
          <button type="button" onClick={onRetry} className={`mt-3 ${SECONDARY_BUTTON}`}>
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
        <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
          {PICKER_COPY.cancel}
        </button>
        <button
          type="button"
          data-testid="run-confirm"
          disabled
          className={`ml-auto ${PRIMARY_BUTTON}`}
        >
          {PICKER_COPY.confirm}
        </button>
      </div>
    </>
  );
}
