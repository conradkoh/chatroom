'use client';
// Interaction state machine: each handler is small, but the union of phases and
// input paths (mouse drag, touch hold, pointer drag, keyboard) keeps the file's
// branch count high.
// fallow-ignore-file complexity

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';

import {
  QUEUED_DRAG_MIME,
  anchorForSlot,
  insertAfter,
  insertAtSlot,
  originalSlot,
  slotFromHover,
  withoutId,
  type QueuedReorderIntent,
  type QueuedReorderOutcome,
} from './queuedReorderModel';
import { popOverlayDismiss, pushOverlayDismiss } from '../components/shared/overlayDismissStack';
import type { Message } from '../types/message';

/**
 * Interaction state machine for reordering queued messages.
 *
 * Constraints this hook satisfies:
 * - It never copies the message list and never stores an order. `displayed` is
 *   derived from the reactive `messages` prop on every render; local state is
 *   only the phase below.
 * - Exactly one write can be in flight (the `inFlight` ref), and a write only
 *   happens on drop, Done, or Space/Enter — never per arrow press or drag-over.
 * - Escape is stopped from propagating so an enclosing `FixedModal` does not
 *   close while the user is cancelling a lift.
 */

type Phase =
  | { kind: 'idle' }
  | { kind: 'dragging'; movedId: string; slot: number }
  | { kind: 'lifted'; movedId: string; slot: number }
  | { kind: 'saving'; movedId: string; afterId: string | null };

export type QueuedRowState = 'idle' | 'dragging' | 'lifted' | 'saving' | 'locked';

export interface QueuedItemReorderProps {
  index: number;
  total: number;
  isNext: boolean;
  state: QueuedRowState;
  dropEdge: 'before' | 'after' | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Overrides the disabled Move down title (sidebar: more rows exist below). */
  downDisabledTitle?: string;
  registerHandle: (el: HTMLElement | null) => void;
  onHandleDragStart: (e: ReactDragEvent<HTMLElement>) => void;
  onHandleDragEnd: () => void;
  onHandleActivate: () => void;
  onHandleKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
  onHandlePointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onHandlePointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onHandlePointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onHandlePointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onRowDragOver: (e: ReactDragEvent<HTMLElement>) => void;
  onRowDragLeave: (e: ReactDragEvent<HTMLElement>) => void;
  onRowDrop: (e: ReactDragEvent<HTMLElement>) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDone: () => void;
  onCancel: () => void;
}

export interface UseQueuedMessageReorderArgs {
  messages: Message[];
  enabled: boolean;
  /** Rejects on failure so this hook can show feedback. */
  reorder: (intent: QueuedReorderIntent) => Promise<QueuedReorderOutcome>;
  onFeedback: (tone: 'warning' | 'error', message: string) => void;
  clearFeedback: () => void;
}

export interface UseQueuedMessageReorderResult {
  reorderable: boolean;
  displayed: Message[];
  announcement: string;
  itemProps: (messageId: string, index: number) => QueuedItemReorderProps | undefined;
}

const IDLE: Phase = { kind: 'idle' };
const STALE_FEEDBACK = 'That message was already started or removed. Order refreshed.';
const FAILED_FEEDBACK = "Couldn't reorder queued messages. The order was restored.";
/** Hold time before a touch press lifts a queued row for dragging. */
const TOUCH_HOLD_MS = 400;
/** Movement allowed before the hold fires; more means the user meant to scroll. */
const TOUCH_MOVE_TOLERANCE_PX = 8;

function orderById(byId: Map<string, Message>, ids: string[]): Message[] {
  const ordered: Message[] = [];
  for (const id of ids) {
    const message = byId.get(id);
    if (message) ordered.push(message);
  }
  return ordered;
}

function rowState(phase: Phase, messageId: string): QueuedRowState {
  switch (phase.kind) {
    case 'idle':
      return 'idle';
    case 'dragging':
      return phase.movedId === messageId ? 'dragging' : 'idle';
    case 'lifted':
      return phase.movedId === messageId ? 'lifted' : 'idle';
    case 'saving':
      return phase.movedId === messageId ? 'saving' : 'locked';
  }
}

/**
 * The drop line sits between the moved row's neighbours. A slot maps to the
 * `before` edge of the row that follows it, or the `after` edge of the last row
 * at the end of the list. `slot === originalSlot` means "no move", so no line.
 */
function dropEdgeForRow(
  ids: string[],
  movedId: string,
  slot: number,
  rowId: string
): 'before' | 'after' | null {
  if (slot === originalSlot(ids, movedId)) return null;
  const rest = withoutId(ids, movedId);
  const clamped = Math.max(0, Math.min(slot, rest.length));
  if (clamped === 0) return rest[0] === rowId ? 'before' : null;
  if (clamped === rest.length) return rest[clamped - 1] === rowId ? 'after' : null;
  return rest[clamped] === rowId ? 'before' : null;
}

function pickUpAnnouncement(content: string, position: number, total: number): string {
  return `Picked up "${content.slice(0, 40)}", position ${position} of ${total}. Arrow keys move, Space drops, Escape cancels.`;
}

/**
 * Which half of a row a pointer at `y` falls in. The top half means "before".
 * One rule for the mouse path (`dragOver`) and the touch path (`hoverTargetAt`),
 * so a hover never resolves two ways.
 */
function edgeForY(rect: Pick<DOMRect, 'top' | 'height'>, y: number): 'before' | 'after' {
  return y < rect.top + rect.height / 2 ? 'before' : 'after';
}

/**
 * The queued row under a viewport point, plus the edge the drop line implies.
 * Null when the point is outside every row, so a drag that leaves the list keeps
 * its last slot instead of snapping somewhere unrelated.
 */
function hoverTargetAt(x: number, y: number): { id: string; edge: 'before' | 'after' } | null {
  const row = document.elementFromPoint(x, y)?.closest('[data-queued-id]');
  if (!row) return null;
  const id = row.getAttribute('data-queued-id');
  if (!id) return null;
  return { id, edge: edgeForY(row.getBoundingClientRect(), y) };
}

/**
 * A live touch press, from `pointerdown` to `pointerup`.
 *
 * `lifted` is false until the hold fires: a press that ends or moves first is a
 * tap or a scroll and must not start a reorder.
 */
interface TouchDrag {
  pointerId: number;
  movedId: string;
  handle: HTMLElement;
  originX: number;
  originY: number;
  holdTimer: ReturnType<typeof setTimeout> | null;
  lifted: boolean;
}

type RowHandlers = Pick<
  QueuedItemReorderProps,
  | 'registerHandle'
  | 'onHandleDragStart'
  | 'onHandleDragEnd'
  | 'onHandleActivate'
  | 'onHandleKeyDown'
  | 'onHandlePointerDown'
  | 'onHandlePointerMove'
  | 'onHandlePointerUp'
  | 'onHandlePointerCancel'
  | 'onRowDragOver'
  | 'onRowDragLeave'
  | 'onRowDrop'
  | 'onMoveUp'
  | 'onMoveDown'
  | 'onDone'
  | 'onCancel'
>;

export function useQueuedMessageReorder({
  messages,
  enabled,
  reorder,
  onFeedback,
  clearFeedback,
}: UseQueuedMessageReorderArgs): UseQueuedMessageReorderResult {
  const [phase, setPhase] = useState<Phase>(IDLE);
  const [announcement, setAnnouncement] = useState('');
  /**
   * Mirror of `phase` for event handlers. Handlers run between renders, so the
   * ref lets them read the current phase while staying referentially stable —
   * which keeps unaffected rows from re-rendering on every drag-over.
   */
  const phaseRef = useRef<Phase>(IDLE);
  const inFlightRef = useRef(false);
  const handleRefs = useRef(new Map<string, HTMLElement>());
  /** Row whose handle should hold keyboard focus once it is interactive again. */
  const focusRef = useRef<string | null>(null);
  /** Live touch press. Null when no touch drag is running. */
  const touchRef = useRef<TouchDrag | null>(null);
  /** Set on a touch drag release, so the click that follows cannot lift the row. */
  const suppressClickRef = useRef(false);

  const applyPhase = useCallback((next: Phase) => {
    if (phaseRef.current === next) return;
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const byId = useMemo(
    () => new Map(messages.map((message) => [message._id, message])),
    [messages]
  );
  const serverIds = useMemo(() => messages.map((message) => message._id), [messages]);
  const reorderable = enabled && messages.length > 1;

  const displayed = useMemo(() => {
    if (phase.kind === 'lifted') {
      return orderById(byId, insertAtSlot(serverIds, phase.movedId, phase.slot));
    }
    if (phase.kind === 'saving') {
      return orderById(byId, insertAfter(serverIds, phase.movedId, phase.afterId));
    }
    return messages;
  }, [byId, messages, phase, serverIds]);

  const commit = useCallback(
    async (movedId: string, slot: number) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const afterId = anchorForSlot(serverIds, movedId, slot);
      applyPhase({ kind: 'saving', movedId, afterId });
      clearFeedback();
      try {
        const outcome = await reorder({ movedId, afterId });
        applyPhase(IDLE);
        if (outcome === 'stale') onFeedback('warning', STALE_FEEDBACK);
      } catch {
        applyPhase(IDLE);
        onFeedback('error', FAILED_FEEDBACK);
      } finally {
        inFlightRef.current = false;
      }
    },
    [applyPhase, clearFeedback, onFeedback, reorder, serverIds]
  );

  const moveToSlot = useCallback(
    (target: number) => {
      const current = phaseRef.current;
      if (current.kind !== 'lifted') return;
      const total = serverIds.length;
      const next = Math.max(0, Math.min(target, Math.max(0, total - 1)));
      if (next === current.slot) {
        setAnnouncement(next === 0 ? 'Already first.' : 'Already last.');
        return;
      }
      applyPhase({ ...current, slot: next });
      setAnnouncement(`Moved to position ${next + 1} of ${total}.`);
    },
    [applyPhase, serverIds.length]
  );

  const activate = useCallback(
    (movedId: string) => {
      if (!reorderable) return;
      if (phaseRef.current.kind !== 'idle') return;
      const slot = originalSlot(serverIds, movedId);
      if (slot === -1) return;
      focusRef.current = movedId;
      applyPhase({ kind: 'lifted', movedId, slot });
      const content = byId.get(movedId)?.content ?? '';
      setAnnouncement(pickUpAnnouncement(content, slot + 1, serverIds.length));
    },
    [applyPhase, byId, reorderable, serverIds]
  );

  const done = useCallback(() => {
    const current = phaseRef.current;
    if (current.kind !== 'lifted') return;
    setAnnouncement(`Dropped at position ${current.slot + 1} of ${serverIds.length}.`);
    if (current.slot === originalSlot(serverIds, current.movedId)) {
      applyPhase(IDLE);
      return;
    }
    void commit(current.movedId, current.slot);
  }, [applyPhase, commit, serverIds]);

  const cancel = useCallback(() => {
    if (phaseRef.current.kind !== 'lifted') return;
    applyPhase(IDLE);
    setAnnouncement('Reorder cancelled.');
  }, [applyPhase]);

  const moveBy = useCallback(
    (delta: number) => {
      const current = phaseRef.current;
      if (current.kind !== 'lifted') return;
      moveToSlot(current.slot + delta);
    },
    [moveToSlot]
  );

  const dragStart = useCallback(
    (movedId: string, e: ReactDragEvent<HTMLElement>) => {
      if (!reorderable || phaseRef.current.kind !== 'idle') {
        e.preventDefault();
        return;
      }
      e.dataTransfer.setData(QUEUED_DRAG_MIME, movedId);
      e.dataTransfer.effectAllowed = 'move';
      const rowEl = e.currentTarget.closest('[data-queued-id]');
      if (rowEl instanceof HTMLElement) e.dataTransfer.setDragImage(rowEl, 16, 16);
      applyPhase({ kind: 'dragging', movedId, slot: originalSlot(serverIds, movedId) });
    },
    [applyPhase, reorderable, serverIds]
  );

  const dragOver = useCallback(
    (hoverId: string, e: ReactDragEvent<HTMLElement>) => {
      if (!reorderable) return;
      // A foreign drag (files, text) gets no preventDefault, so no drop is allowed
      // and no line is drawn.
      if (!Array.from(e.dataTransfer?.types ?? []).includes(QUEUED_DRAG_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const current = phaseRef.current;
      if (current.kind !== 'dragging') return;
      const edge = edgeForY(e.currentTarget.getBoundingClientRect(), e.clientY);
      const hoverSlot = slotFromHover(serverIds, current.movedId, hoverId, edge);
      // Hovering the moved row itself resolves to its own slot: no drop line.
      const nextSlot = hoverSlot ?? originalSlot(serverIds, current.movedId);
      if (nextSlot !== current.slot) applyPhase({ ...current, slot: nextSlot });
    },
    [applyPhase, reorderable, serverIds]
  );

  const dragLeave = useCallback(
    (e: ReactDragEvent<HTMLElement>) => {
      const current = phaseRef.current;
      if (current.kind !== 'dragging') return;
      const related = e.relatedTarget;
      if (related instanceof Node && e.currentTarget.contains(related)) return;
      const reset = originalSlot(serverIds, current.movedId);
      if (current.slot !== reset) applyPhase({ ...current, slot: reset });
    },
    [applyPhase, serverIds]
  );

  const dragEnd = useCallback(() => {
    if (phaseRef.current.kind === 'dragging') applyPhase(IDLE);
  }, [applyPhase]);

  const drop = useCallback(
    (e: ReactDragEvent<HTMLElement>) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes(QUEUED_DRAG_MIME)) return;
      e.preventDefault();
      const current = phaseRef.current;
      if (current.kind !== 'dragging') return;
      if (current.slot === originalSlot(serverIds, current.movedId)) {
        applyPhase(IDLE);
        return;
      }
      void commit(current.movedId, current.slot);
    },
    [applyPhase, commit, serverIds]
  );

  const handleKeyDown = useCallback(
    (movedId: string, e: ReactKeyboardEvent<HTMLElement>) => {
      const current = phaseRef.current;
      if (current.kind === 'idle') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          activate(movedId);
        }
        return;
      }
      if (current.kind !== 'lifted' || current.movedId !== movedId) return;
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          moveBy(-1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          moveBy(1);
          break;
        case 'Home':
          e.preventDefault();
          moveToSlot(0);
          break;
        case 'End':
          e.preventDefault();
          moveToSlot(serverIds.length - 1);
          break;
        case ' ':
        case 'Enter':
          e.preventDefault();
          done();
          break;
        case 'Escape':
          e.preventDefault();
          // Keep the enclosing FixedModal open while cancelling the lift.
          e.stopPropagation();
          cancel();
          break;
      }
    },
    [activate, cancel, done, moveBy, moveToSlot, serverIds.length]
  );

  /**
   * Touch press-and-hold drag. A finger never starts a native HTML5 drag, so the
   * hold timer is the only way a touch press can reach the `lifted` phase.
   *
   * The pointer is captured when the hold fires, not at the press: before that
   * the press may still become a scroll, and a short press must still reach
   * `onClick` for tap-to-lift.
   */
  const pointerDown = useCallback(
    (movedId: string, e: ReactPointerEvent<HTMLElement>) => {
      // A release click from an earlier touch drag must not swallow this press.
      suppressClickRef.current = false;
      // A mouse keeps the native drag path: a `dragstart` follows this press.
      if (e.pointerType === 'mouse') return;
      // A lifted row can unmount mid-drag, which releases the pointer capture. The
      // `pointerup` then lands on another element and this hook never sees it, so
      // the record survives with a detached grip. Drop it, or every later touch
      // press returns below.
      const stale = touchRef.current;
      if (stale && !stale.handle.isConnected) {
        if (stale.holdTimer !== null) clearTimeout(stale.holdTimer);
        touchRef.current = null;
      }
      if (!reorderable || phaseRef.current.kind !== 'idle') return;
      if (touchRef.current) return;
      const handle = e.currentTarget;
      const touch: TouchDrag = {
        pointerId: e.pointerId,
        movedId,
        handle,
        originX: e.clientX,
        originY: e.clientY,
        holdTimer: null,
        lifted: false,
      };
      touchRef.current = touch;
      touch.holdTimer = setTimeout(() => {
        // A tap, a keyboard lift or a server change may have taken the interaction,
        // and a delete may have removed the handle from the document.
        if (touchRef.current !== touch || phaseRef.current.kind !== 'idle') return;
        if (!touch.handle.isConnected) {
          touchRef.current = null;
          return;
        }
        touch.holdTimer = null;
        touch.lifted = true;
        touch.handle.setPointerCapture(touch.pointerId);
        activate(movedId);
      }, TOUCH_HOLD_MS);
    },
    [activate, reorderable]
  );

  /**
   * Slot resolution for a lifted touch drag. Two cases differ from the mouse path
   * on purpose, so a later reader does not align them by accident:
   *
   * (a) Over the moved row itself `slotFromHover` returns null. `dragOver` falls
   *     back to `originalSlot`, which cancels a pending move; this path keeps the
   *     current slot, so passing back over the lifted row does not reorder the list
   *     under the finger.
   * (b) A release outside every row keeps the last slot, and `pointerUp` commits
   *     it. On the mouse path `dragLeave` resets the slot and no `drop` fires, so
   *     nothing is committed. A finger sends no "left the list" signal, so the last
   *     row under the finger is the choice.
   */
  const pointerMove = useCallback(
    (movedId: string, e: ReactPointerEvent<HTMLElement>) => {
      const touch = touchRef.current;
      if (!touch || touch.pointerId !== e.pointerId) return;
      if (!touch.lifted) {
        // Movement before the hold is a scroll or a sloppy tap: drop the timer and
        // leave the phase to the browser.
        const moved = Math.hypot(e.clientX - touch.originX, e.clientY - touch.originY);
        if (moved > TOUCH_MOVE_TOLERANCE_PX) {
          if (touch.holdTimer !== null) clearTimeout(touch.holdTimer);
          touchRef.current = null;
        }
        return;
      }
      const current = phaseRef.current;
      if (current.kind !== 'lifted' || current.movedId !== movedId) return;
      const target = hoverTargetAt(e.clientX, e.clientY);
      if (!target) return;
      const nextSlot = slotFromHover(serverIds, current.movedId, target.id, target.edge);
      if (nextSlot === null || nextSlot === current.slot) return;
      applyPhase({ ...current, slot: nextSlot });
    },
    [applyPhase, serverIds]
  );

  /**
   * Ends a live touch press, from the grip's own handler or from the window
   * fallback. `cancelled` reports `pointercancel`.
   */
  const finishTouch = useCallback(
    (pointerId: number, cancelled: boolean) => {
      const touch = touchRef.current;
      if (!touch || touch.pointerId !== pointerId) return;
      if (touch.holdTimer !== null) clearTimeout(touch.holdTimer);
      touchRef.current = null;
      if (!touch.lifted) return;
      // The release also produces a click on the grip. That click must not lift the
      // row this drag just dropped.
      suppressClickRef.current = true;
      if (touch.handle.hasPointerCapture(pointerId)) {
        touch.handle.releasePointerCapture(pointerId);
      }
      if (cancelled) cancel();
      else done();
    },
    [cancel, done]
  );

  const pointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => finishTouch(e.pointerId, false),
    [finishTouch]
  );

  const pointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => finishTouch(e.pointerId, true),
    [finishTouch]
  );

  /**
   * A live touch press also ends on the window. Removing the pointer-capture
   * target releases the capture, so the `pointerup` goes to whatever is under the
   * finger and a detached grip never receives its own event. Without this
   * listener the record would stay set and block every later touch press.
   */
  useEffect(() => {
    const onPointerUp = (e: PointerEvent) => finishTouch(e.pointerId, false);
    const onPointerCancel = (e: PointerEvent) => finishTouch(e.pointerId, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [finishTouch]);

  // A row can unmount mid-press (a delete or a server refresh): clear the timer so
  // it cannot fire against a detached handle.
  useEffect(
    () => () => {
      const touch = touchRef.current;
      if (touch?.holdTimer != null) clearTimeout(touch.holdTimer);
      touchRef.current = null;
    },
    []
  );

  /** Stable per-row handler bundle: identity changes only when the row set does. */
  const rowHandlers = useMemo(() => {
    const map = new Map<string, RowHandlers>();
    for (const message of displayed) {
      const id = message._id;
      map.set(id, {
        registerHandle: (el) => {
          if (el) handleRefs.current.set(id, el);
          else handleRefs.current.delete(id);
        },
        onHandleDragStart: (e) => dragStart(id, e),
        onHandleDragEnd: dragEnd,
        onHandleActivate: () => {
          // The click that follows a touch drag release must not lift the row.
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          activate(id);
        },
        onHandleKeyDown: (e) => handleKeyDown(id, e),
        onHandlePointerDown: (e) => pointerDown(id, e),
        onHandlePointerMove: (e) => pointerMove(id, e),
        onHandlePointerUp: pointerUp,
        onHandlePointerCancel: pointerCancel,
        onRowDragOver: (e) => dragOver(id, e),
        onRowDragLeave: dragLeave,
        onRowDrop: drop,
        onMoveUp: () => moveBy(-1),
        onMoveDown: () => moveBy(1),
        onDone: done,
        onCancel: cancel,
      });
    }
    return map;
  }, [
    activate,
    cancel,
    displayed,
    done,
    dragEnd,
    dragLeave,
    dragOver,
    dragStart,
    drop,
    handleKeyDown,
    moveBy,
    pointerCancel,
    pointerDown,
    pointerMove,
    pointerUp,
  ]);

  const itemProps = useCallback(
    (messageId: string, index: number): QueuedItemReorderProps | undefined => {
      if (!reorderable) return undefined;
      const handlers = rowHandlers.get(messageId);
      if (!handlers) return undefined;
      const total = messages.length;
      return {
        index,
        total,
        isNext: index === 0,
        state: rowState(phase, messageId),
        dropEdge:
          phase.kind === 'dragging'
            ? dropEdgeForRow(serverIds, phase.movedId, phase.slot, messageId)
            : null,
        canMoveUp: index > 0,
        canMoveDown: index < total - 1,
        ...handlers,
      };
    },
    [messages.length, phase, reorderable, rowHandlers, serverIds]
  );

  // Keep keyboard focus on the moved handle while React moves its DOM node, and
  // restore it after the handle is swapped for the saving spinner (or after a
  // cancel) once the phase is interactive again.
  const displayedIds = displayed.map((message) => message._id).join(',');
  useEffect(() => {
    const target = focusRef.current;
    if (!target) return;
    if (phase.kind === 'dragging' || phase.kind === 'saving') return;
    const el = handleRefs.current.get(target);
    if (!el) {
      if (phase.kind === 'idle') focusRef.current = null;
      return;
    }
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest' });
    if (phase.kind === 'idle') focusRef.current = null;
  }, [displayedIds, phase]);

  /**
   * Escape must cancel the lift without closing an enclosing `FixedModal`.
   *
   * Overlays dismiss through `overlayDismissStack`, whose window-capture
   * listener stops the event before any React handler runs. While a row is
   * lifted this hook pushes the top entry, so Escape reaches `cancel` here
   * instead of the modal's dismiss handler; the React handler in
   * `onHandleKeyDown` keeps the same behaviour for synthetic events.
   */
  useEffect(() => {
    if (phase.kind !== 'lifted') return;
    const handler = () => cancel();
    pushOverlayDismiss(handler);
    return () => popOverlayDismiss(handler);
  }, [cancel, phase.kind]);

  // Reconcile an in-progress interaction with changes made by someone else.
  useEffect(() => {
    const current = phaseRef.current;
    if (current.kind === 'idle') return;
    if (!messages.some((message) => message._id === current.movedId)) {
      applyPhase(IDLE);
      focusRef.current = null;
      onFeedback('warning', STALE_FEEDBACK);
      return;
    }
    if (
      (current.kind === 'dragging' || current.kind === 'lifted') &&
      (!enabled || messages.length < 2)
    ) {
      applyPhase(IDLE);
      return;
    }
    if (current.kind === 'lifted') {
      const maxSlot = Math.max(0, messages.length - 1);
      if (current.slot > maxSlot) applyPhase({ ...current, slot: maxSlot });
    }
  }, [applyPhase, enabled, messages, onFeedback]);

  return { reorderable, displayed, announcement, itemProps };
}
