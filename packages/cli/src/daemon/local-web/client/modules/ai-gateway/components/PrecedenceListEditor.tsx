import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { PrecedenceFeedback, PrecedenceOrder } from '../hooks/use-precedence-order';
import type { ConnectionView } from '../schemas';
import { PrecedenceAddConnectionPopover } from './PrecedenceAddConnectionPopover';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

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

export function PrecedenceFeedbackStrip({
  feedback,
  disabled = false,
  onRetry,
}: {
  feedback: PrecedenceFeedback;
  disabled?: boolean;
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
      {feedback?.kind === 'auto' ? (
        <span role="status" className="flex items-center gap-1 text-chatroom-text-muted">
          <RefreshCw className="size-3" aria-hidden="true" />
          Order updated automatically
        </span>
      ) : null}
      {feedback?.kind === 'applied' ? (
        <span className="flex min-w-0 items-center gap-1 text-chatroom-status-success">
          <Check className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            Precedence applied from {feedback.sourceModel}
          </span>
        </span>
      ) : null}
      {feedback?.kind === 'error' ? (
        <span
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-2 text-chatroom-status-error"
        >
          <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{feedback.message}</span>
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onRetry}>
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
  disabled = false,
}: {
  model: string;
  connectionsById: Map<string, ConnectionView>;
  availableConnections: ConnectionView[];
  order: PrecedenceOrder;
  disabled?: boolean;
}) {
  const {
    displayIds,
    pending,
    feedback,
    autoMovedId,
    commit,
    retry,
    announcement,
    focusRequest,
    clearFocusRequest,
  } = order;
  const locked = pending || disabled;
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
    if (locked) return;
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
    void commit(next, { connectionId }, announcement);
  };

  const removeAt = (index: number) => {
    if (locked) return;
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
    void commit(next, { connectionId: neighborId }, announcement);
  };

  return (
    <div className="flex flex-col gap-2">
      {availableConnections.length > 0 ? (
        <div className="flex justify-end">
          <PrecedenceAddConnectionPopover
            model={model}
            available={availableConnections}
            disabled={locked}
            onAdd={(id) => {
              const label = connectionsById.get(id)?.label ?? '';
              void commit([...displayIds, id], { connectionId: id }, `Added ${label} to ${model}.`);
            }}
          />
        </div>
      ) : null}
      <ol
        aria-busy={pending}
        aria-disabled={disabled || undefined}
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
              draggable={dragArmed === index && !locked}
              onDragStart={(e) => {
                if (locked) {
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
                if (draggedIndex === null || locked) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                setOver({ index, position });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (locked) {
                  resetDrag();
                  return;
                }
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
              data-auto-moved={autoMovedId === id ? 'true' : undefined}
              className={cn(
                'relative flex min-h-[44px] items-center gap-2 bg-chatroom-bg-primary px-2 py-1.5',
                draggedIndex === index && 'opacity-60',
                autoMovedId === id && 'bg-chatroom-bg-hover'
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
                  if (!locked) setDragArmed(index);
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
                  disabled={locked || isFirst}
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
                  disabled={locked || isLast}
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
                  disabled={locked}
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
      <PrecedenceFeedbackStrip
        feedback={feedback}
        disabled={disabled}
        onRetry={() => void retry()}
      />
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
