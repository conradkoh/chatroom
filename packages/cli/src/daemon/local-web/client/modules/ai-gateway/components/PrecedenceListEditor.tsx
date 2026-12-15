import { AlertCircle, ArrowDown, ArrowUp, Check, GripVertical, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ConnectionView } from '../types';
import { PrecedenceAddConnectionPopover } from './PrecedenceAddConnectionPopover';

import type { SocketAck } from '@/api/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type PrecedenceFeedback =
  { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string } | null;

export type PrecedenceFocus = { connectionId: string; preferred: 'up' | 'down' };

type PrecedenceAck = SocketAck<{ model: string; connectionIds: string[] }>;

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function moveId(
  ids: string[],
  from: number,
  targetIndex: number,
  position: 'before' | 'after'
): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (!moved) return ids;
  let insertIndex = position === 'before' ? targetIndex : targetIndex + 1;
  if (from < insertIndex) insertIndex -= 1;
  if (insertIndex === from) return ids;
  next.splice(insertIndex, 0, moved);
  return next;
}

export function usePrecedenceOrder(input: {
  model: string;
  connectionIds: string[];
  onSetPrecedence: (input: { model: string; connectionIds: string[] }) => Promise<PrecedenceAck>;
}): {
  displayIds: string[];
  pending: boolean;
  feedback: PrecedenceFeedback;
  attemptedIds: string[] | null;
  commit: (
    nextIds: string[],
    focus?: PrecedenceFocus,
    successAnnouncement?: string
  ) => Promise<void>;
  retry: () => Promise<void>;
  announcement: string;
  setAnnouncement: (value: string) => void;
  focusRequest: PrecedenceFocus | null;
  clearFocusRequest: () => void;
} {
  const { model, connectionIds, onSetPrecedence } = input;
  const [displayIds, setDisplayIdsState] = useState<string[]>(connectionIds);
  const displayIdsRef = useRef<string[]>(connectionIds);
  const setDisplayIds = useCallback((next: string[]) => {
    displayIdsRef.current = next;
    setDisplayIdsState(next);
  }, []);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [feedback, setFeedback] = useState<PrecedenceFeedback>(null);
  const [attemptedIds, setAttemptedIds] = useState<string[] | null>(null);
  const attemptedIdsRef = useRef<string[] | null>(null);
  const attemptedFocusRef = useRef<PrecedenceFocus | null>(null);
  const attemptedAnnouncementRef = useRef<string | undefined>(undefined);
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState<PrecedenceFocus | null>(null);
  const clearFocusRequest = useCallback(() => setFocusRequest(null), []);
  const confirmedIdsRef = useRef<string[]>(connectionIds);
  confirmedIdsRef.current = connectionIds;
  const previousPropOrderRef = useRef<string[]>(connectionIds);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pending) return;
    const propOrderChanged = !sameOrder(previousPropOrderRef.current, connectionIds);
    previousPropOrderRef.current = connectionIds;
    if (propOrderChanged && !sameOrder(connectionIds, displayIdsRef.current)) {
      setDisplayIds(connectionIds);
    }
  }, [connectionIds, pending, setDisplayIds]);

  const commit = useCallback(
    async (nextIds: string[], focus?: PrecedenceFocus, successAnnouncement?: string) => {
      if (pendingRef.current) return;
      if (sameOrder(nextIds, displayIdsRef.current)) return;

      pendingRef.current = true;
      setPending(true);
      attemptedIdsRef.current = nextIds;
      setAttemptedIds(nextIds);
      attemptedFocusRef.current = focus ?? null;
      attemptedAnnouncementRef.current = successAnnouncement;
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      setFeedback({ kind: 'saving' });
      setDisplayIds(nextIds);

      let ack: PrecedenceAck;
      try {
        ack = await onSetPrecedence({ model, connectionIds: nextIds });
      } catch (error) {
        ack = {
          ok: false,
          error: {
            code: 'internal_error',
            message: error instanceof Error ? error.message : 'Request failed',
          },
        };
      }

      if (!activeRef.current) return;
      pendingRef.current = false;
      setPending(false);

      if (ack.ok) {
        setDisplayIds(ack.data.connectionIds);
        setFeedback({ kind: 'saved' });
        if (successAnnouncement !== undefined) setAnnouncement(successAnnouncement);
        if (focus) setFocusRequest(focus);
        savedTimerRef.current = setTimeout(() => {
          savedTimerRef.current = null;
          if (!activeRef.current) return;
          setFeedback((prev) => (prev?.kind === 'saved' ? null : prev));
        }, 2000);
      } else {
        setDisplayIds(confirmedIdsRef.current);
        setFeedback({ kind: 'error', message: `Could not save order. ${ack.error.message}` });
      }
    },
    [model, onSetPrecedence, setAnnouncement, setDisplayIds]
  );

  const retry = useCallback(async () => {
    const ids = attemptedIdsRef.current;
    if (!ids) return;
    await commit(ids, attemptedFocusRef.current ?? undefined, attemptedAnnouncementRef.current);
  }, [commit]);

  return {
    displayIds,
    pending,
    feedback,
    attemptedIds,
    commit,
    retry,
    announcement,
    setAnnouncement,
    focusRequest,
    clearFocusRequest,
  };
}

export type PrecedenceOrder = ReturnType<typeof usePrecedenceOrder>;

export function PrecedenceFeedbackStrip({
  feedback,
  onRetry,
}: {
  feedback: PrecedenceFeedback;
  onRetry: () => void;
}) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 text-xs">
      {feedback?.kind === 'saving' ? (
        <span role="status" className="flex items-center gap-1 text-chatroom-text-muted">
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          Saving order…
        </span>
      ) : null}
      {feedback?.kind === 'saved' ? (
        <span role="status" className="flex items-center gap-1 text-chatroom-status-success">
          <Check className="size-3" aria-hidden="true" />
          Order saved
        </span>
      ) : null}
      {feedback?.kind === 'error' ? (
        <span
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-2 text-chatroom-status-error"
        >
          <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{feedback.message}</span>
          <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function PrecedenceListEditor({
  model,
  connectionsById,
  availableConnections,
  order,
}: {
  model: string;
  connectionIds: string[];
  connectionsById: Map<string, ConnectionView>;
  availableConnections: ConnectionView[];
  order: PrecedenceOrder;
}) {
  const {
    displayIds,
    pending,
    feedback,
    commit,
    retry,
    announcement,
    focusRequest,
    clearFocusRequest,
  } = order;
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [over, setOver] = useState<{ index: number; position: 'before' | 'after' } | null>(null);
  const [dragArmed, setDragArmed] = useState<number | null>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (!focusRequest) return;
    const up = buttonRefs.current.get(`${focusRequest.connectionId}:up`);
    const down = buttonRefs.current.get(`${focusRequest.connectionId}:down`);
    if (up && !up.disabled) up.focus();
    else if (down && !down.disabled) down.focus();
    clearFocusRequest();
  }, [focusRequest, displayIds, clearFocusRequest]);

  const resetDrag = () => {
    setDraggedIndex(null);
    setOver(null);
    setDragArmed(null);
  };

  const moveByKeyboard = (index: number, delta: -1 | 1) => {
    if (pending) return;
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= displayIds.length) return;
    const connectionId = displayIds[index];
    if (!connectionId) return;
    const label = connectionsById.get(connectionId)?.label ?? '';
    const next = [...displayIds];
    const targetId = next[targetIndex];
    next[targetIndex] = connectionId;
    if (!targetId) return;
    next[index] = targetId;
    const announcement = `${label} moved to position ${targetIndex + 1} of ${next.length}`;
    void commit(next, { connectionId, preferred: delta === -1 ? 'up' : 'down' }, announcement);
  };

  const removeAt = (index: number) => {
    if (pending) return;
    const connectionId = displayIds[index];
    if (!connectionId) return;
    const label = connectionsById.get(connectionId)?.label ?? '';
    const next = displayIds.filter((_, currentIndex) => currentIndex !== index);
    const announcement = `Removed ${label} from ${model}.`;
    if (next.length === 0) {
      void commit(next, undefined, announcement);
      return;
    }
    const neighborId = next[Math.min(index, next.length - 1)];
    if (!neighborId) return;
    void commit(
      next,
      { connectionId: neighborId, preferred: index >= next.length ? 'up' : 'down' },
      announcement
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {availableConnections.length > 0 ? (
        <div className="flex justify-end">
          <PrecedenceAddConnectionPopover
            model={model}
            available={availableConnections}
            disabled={pending}
            onAdd={(id) => {
              const label = connectionsById.get(id)?.label ?? '';
              void commit(
                [...displayIds, id],
                { connectionId: id, preferred: 'up' },
                `Added ${label} to ${model}.`
              );
            }}
          />
        </div>
      ) : null}
      <ol
        aria-busy={pending}
        className="flex flex-col divide-y divide-chatroom-border border border-chatroom-border"
      >
        {displayIds.map((id, index) => {
          const connection = connectionsById.get(id);
          if (!connection) return null;
          const drop = over?.index === index ? over.position : null;
          const isFirst = index === 0;
          const isLast = index === displayIds.length - 1;
          return (
            <li
              key={id}
              draggable={dragArmed === index && !pending}
              onDragStart={(e) => {
                if (pending) {
                  e.preventDefault();
                  return;
                }
                if (e.dataTransfer) {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', id);
                }
                setDraggedIndex(index);
              }}
              onDragOver={(e) => {
                if (draggedIndex === null || draggedIndex === index || pending) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                setOver({ index, position });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (draggedIndex === null || !over) return;
                if (draggedIndex === index) {
                  resetDrag();
                  return;
                }
                const next = moveId(displayIds, draggedIndex, over.index, over.position);
                resetDrag();
                if (next === displayIds) return;
                void commit(next);
              }}
              onDragEnd={resetDrag}
              className={cn(
                'relative flex min-h-[44px] items-center gap-2 bg-chatroom-bg-primary px-2 py-1.5',
                draggedIndex === index && 'opacity-60'
              )}
            >
              {drop === 'before' ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 -top-px h-0.5 bg-chatroom-accent"
                />
              ) : null}
              {drop === 'after' ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 bg-chatroom-accent"
                />
              ) : null}
              <span
                aria-hidden="true"
                onPointerDown={() => {
                  if (!pending) setDragArmed(index);
                }}
                onPointerUp={() => setDragArmed(null)}
                className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center text-chatroom-text-muted hover:text-chatroom-text-primary"
              >
                <GripVertical className="size-4" />
              </span>
              <span className="w-4 shrink-0 font-mono text-xs tabular-nums text-chatroom-text-muted">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className="line-clamp-2 break-words text-xs font-medium [overflow-wrap:anywhere] sm:text-sm"
                  title={connection.label}
                >
                  {connection.label}
                </span>
                {!connection.enabled ? (
                  <span className="ml-2 text-[10px] uppercase tracking-wide text-chatroom-text-muted">
                    Disabled
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <Button
                  ref={(element) => {
                    const key = `${id}:up`;
                    if (element) buttonRefs.current.set(key, element);
                    else buttonRefs.current.delete(key);
                  }}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 px-0"
                  disabled={pending || isFirst}
                  aria-label={`Move ${connection.label} up in ${model}`}
                  title={`Move ${connection.label} up`}
                  onClick={() => moveByKeyboard(index, -1)}
                >
                  <ArrowUp className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  ref={(element) => {
                    const key = `${id}:down`;
                    if (element) buttonRefs.current.set(key, element);
                    else buttonRefs.current.delete(key);
                  }}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 px-0"
                  disabled={pending || isLast}
                  aria-label={`Move ${connection.label} down in ${model}`}
                  title={`Move ${connection.label} down`}
                  onClick={() => moveByKeyboard(index, 1)}
                >
                  <ArrowDown className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 px-0 text-chatroom-text-muted hover:text-chatroom-status-error"
                  disabled={pending}
                  aria-label={`Remove ${connection.label} from ${model}`}
                  title={`Remove ${connection.label}`}
                  onClick={() => removeAt(index)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </span>
            </li>
          );
        })}
      </ol>
      <PrecedenceFeedbackStrip feedback={feedback} onRetry={() => void retry()} />
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
