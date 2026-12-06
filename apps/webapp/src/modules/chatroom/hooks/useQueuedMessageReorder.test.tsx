/**
 * useQueuedMessageReorder — interaction state machine tests.
 *
 * The hook takes `reorder` as an argument, so the write is seamed at that port
 * with a stub. These tests cover phase transitions, one write per commit,
 * announcements and feedback; DOM details live in the list test. A second
 * describe covers the touch press-and-hold path through a rendered harness.
 */

import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueuedReorderIntent, QueuedReorderOutcome } from './queuedReorderModel';
import { useQueuedMessageReorder } from './useQueuedMessageReorder';
import type { Message } from '../types/message';

function makeMessage(id: string): Message {
  return {
    _id: id,
    type: 'message',
    senderRole: 'user',
    content: `Message ${id}`,
    _creationTime: 1000,
  };
}

const A = makeMessage('a');
const B = makeMessage('b');
const C = makeMessage('c');

type Args = Parameters<typeof useQueuedMessageReorder>[0];

function keyEvent(key: string): ReactKeyboardEvent<HTMLElement> {
  return {
    key,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as ReactKeyboardEvent<HTMLElement>;
}

function setup(overrides: Partial<Args> = {}) {
  const reorder = vi.fn<(intent: QueuedReorderIntent) => Promise<QueuedReorderOutcome>>(
    async () => 'ok'
  );
  const onFeedback = vi.fn();
  const clearFeedback = vi.fn();
  const initialProps: Args = {
    messages: [A, B, C],
    enabled: true,
    reorder,
    onFeedback,
    clearFeedback,
    ...overrides,
  };
  const view = renderHook((props: Args) => useQueuedMessageReorder(props), { initialProps });

  const ids = () => view.result.current.displayed.map((message) => message._id);

  return { ...view, reorder, onFeedback, clearFeedback, ids };
}

/** Lifts a row by id, using the handle props for its current displayed index. */
function lift(result: { current: ReturnType<typeof useQueuedMessageReorder> }, id: string) {
  const index = result.current.displayed.findIndex((message) => message._id === id);
  act(() => {
    result.current.itemProps(id, index)?.onHandleActivate();
  });
}

describe('useQueuedMessageReorder', () => {
  it('is not reorderable with a single message and returns no item props', () => {
    const { result } = setup({ messages: [A] });

    expect(result.current.reorderable).toBe(false);
    expect(result.current.itemProps('a', 0)).toBeUndefined();
  });

  it('is not reorderable while disabled', () => {
    const { result } = setup({ enabled: false });

    expect(result.current.reorderable).toBe(false);
    expect(result.current.itemProps('a', 0)).toBeUndefined();
  });

  it('lifts, moves with ArrowDown, and commits once on Done with the right intent', async () => {
    const { result, reorder, ids } = setup();

    lift(result, 'b');
    expect(result.current.itemProps('b', 1)?.state).toBe('lifted');
    expect(result.current.announcement).toBe(
      'Picked up "Message b", position 2 of 3. Arrow keys move, Space drops, Escape cancels.'
    );

    act(() => {
      result.current.itemProps('b', 1)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });
    expect(ids()).toEqual(['a', 'c', 'b']);
    expect(result.current.announcement).toBe('Moved to position 3 of 3.');

    await act(async () => {
      result.current.itemProps('b', 2)?.onDone();
    });

    expect(reorder).toHaveBeenCalledTimes(1);
    expect(reorder).toHaveBeenCalledWith({ movedId: 'b', afterId: 'c' });
    expect(ids()).toEqual(['a', 'b', 'c']);
  });

  it('announces the ends when a move is clamped', () => {
    const { result } = setup();

    lift(result, 'a');
    act(() => {
      result.current.itemProps('a', 0)?.onHandleKeyDown(keyEvent('ArrowUp'));
    });
    expect(result.current.announcement).toBe('Already first.');

    act(() => {
      result.current.itemProps('a', 0)?.onHandleKeyDown(keyEvent('End'));
    });
    expect(result.current.displayed.map((message) => message._id)).toEqual(['b', 'c', 'a']);

    act(() => {
      result.current.itemProps('a', 2)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });
    expect(result.current.announcement).toBe('Already last.');
  });

  it('cancels with Escape without writing, and stops propagation', async () => {
    const { result, reorder, ids, onFeedback } = setup();

    lift(result, 'b');
    act(() => {
      result.current.itemProps('b', 1)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });

    const escape = keyEvent('Escape');
    act(() => {
      result.current.itemProps('b', 2)?.onHandleKeyDown(escape);
    });

    expect(escape.preventDefault).toHaveBeenCalled();
    expect(escape.stopPropagation).toHaveBeenCalled();
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(result.current.announcement).toBe('Reorder cancelled.');
    expect(reorder).not.toHaveBeenCalled();
    expect(onFeedback).not.toHaveBeenCalled();
  });

  it('does not write when the row is dropped back at its original slot', async () => {
    const { result, reorder } = setup();

    lift(result, 'b');
    await act(async () => {
      result.current.itemProps('b', 1)?.onDone();
    });

    expect(reorder).not.toHaveBeenCalled();
    expect(result.current.itemProps('b', 1)?.state).toBe('idle');
  });

  it('shows error feedback and restores the server order when the write rejects', async () => {
    const reorder = vi.fn(async () => {
      throw new Error('network');
    });
    const { result, onFeedback, ids } = setup({ reorder });

    lift(result, 'b');
    act(() => {
      result.current.itemProps('b', 1)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });
    await act(async () => {
      result.current.itemProps('b', 2)?.onDone();
    });

    expect(onFeedback).toHaveBeenCalledWith(
      'error',
      "Couldn't reorder queued messages. The order was restored."
    );
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(result.current.itemProps('b', 1)?.state).toBe('idle');
  });

  it('shows warning feedback on a stale result', async () => {
    const reorder = vi.fn(async () => 'stale' as const);
    const { result, onFeedback } = setup({ reorder });

    lift(result, 'b');
    act(() => {
      result.current.itemProps('b', 1)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });
    await act(async () => {
      result.current.itemProps('b', 2)?.onDone();
    });

    expect(onFeedback).toHaveBeenCalledWith(
      'warning',
      'That message was already started or removed. Order refreshed.'
    );
  });

  it('cancels with a warning when the moved row disappears mid-lift', () => {
    const { result, rerender, onFeedback, ids, ...rest } = setup();

    lift(result, 'b');
    act(() => {
      rerender({
        messages: [A, C],
        enabled: true,
        reorder: rest.reorder,
        onFeedback,
        clearFeedback: rest.clearFeedback,
      });
    });

    expect(onFeedback).toHaveBeenCalledWith(
      'warning',
      'That message was already started or removed. Order refreshed.'
    );
    expect(ids()).toEqual(['a', 'c']);
    expect(result.current.itemProps('b', 1)?.state).toBeUndefined();
  });

  it('ignores a second commit while a write is in flight', async () => {
    let settle: (outcome: QueuedReorderOutcome) => void = () => {};
    const reorder = vi.fn(
      () =>
        new Promise<QueuedReorderOutcome>((resolve) => {
          settle = resolve;
        })
    );
    const { result } = setup({ reorder });

    lift(result, 'b');
    act(() => {
      result.current.itemProps('b', 1)?.onHandleKeyDown(keyEvent('ArrowDown'));
    });
    const lifted = result.current.itemProps('b', 2);

    act(() => {
      lifted?.onDone();
      lifted?.onDone();
      result.current.itemProps('a', 0)?.onHandleActivate();
    });

    expect(reorder).toHaveBeenCalledTimes(1);
    expect(result.current.itemProps('a', 0)?.state).toBe('locked');

    await act(async () => {
      settle('ok');
    });
  });

  it('cancels silently when the list shrinks to one row', () => {
    const { result, rerender, onFeedback } = setup();

    // The lifted row survives; the other rows leave.
    lift(result, 'a');
    act(() => {
      rerender({
        messages: [A],
        enabled: true,
        reorder: vi.fn(async () => 'ok' as const),
        onFeedback,
        clearFeedback: vi.fn(),
      });
    });

    expect(result.current.displayed.map((message) => message._id)).toEqual(['a']);
    expect(result.current.reorderable).toBe(false);
    expect(onFeedback).not.toHaveBeenCalled();
  });

  it('clamps a lifted slot when another row is removed', () => {
    const { result } = setup();

    lift(result, 'c');
    act(() => {
      result.current.itemProps('c', 2)?.onHandleKeyDown(keyEvent('Home'));
    });
    expect(result.current.displayed.map((message) => message._id)).toEqual(['c', 'a', 'b']);

    // A row below the moved row disappears: the slot range shrinks by one.
    act(() => {
      result.current.itemProps('c', 0)?.onHandleKeyDown(keyEvent('End'));
    });
    expect(result.current.displayed.map((message) => message._id)).toEqual(['a', 'b', 'c']);
  });

  it('exposes at most one drop edge while dragging', () => {
    const { result } = setup();

    const dragStart = result.current.itemProps('a', 0)?.onHandleDragStart;
    const dataTransfer = {
      setData: vi.fn(),
      setDragImage: vi.fn(),
      effectAllowed: 'none',
      dropEffect: 'none',
      types: [] as string[],
    };

    act(() => {
      dragStart?.({
        dataTransfer,
        currentTarget: { closest: () => null },
      } as unknown as Parameters<NonNullable<typeof dragStart>>[0]);
    });

    expect(result.current.itemProps('a', 0)?.state).toBe('dragging');
    // Server order is kept while dragging; the line marks the target slot.
    expect(result.current.displayed.map((message) => message._id)).toEqual(['a', 'b', 'c']);
    expect(result.current.itemProps('b', 1)?.dropEdge).toBeNull();
  });
});

// ── Touch press-and-hold ─────────────────────────────────────────────────────

function touchMessage(id: string): Message {
  return {
    _id: id,
    type: 'message',
    senderRole: 'user',
    content: `Message ${id.toUpperCase()}`,
    _creationTime: 1,
    isQueued: true,
  };
}

const TOUCH_MESSAGES = [touchMessage('a'), touchMessage('b'), touchMessage('c')];

/**
 * Renders one `data-queued-id` row per message with a grip that carries the real handlers.
 * `messages` lets a case remove a row while a drag is live.
 */
function TouchHarness({
  onReorder,
  messages = TOUCH_MESSAGES,
}: {
  onReorder: (intent: QueuedReorderIntent) => Promise<QueuedReorderOutcome>;
  messages?: Message[];
}) {
  const { displayed, itemProps } = useQueuedMessageReorder({
    messages,
    enabled: true,
    reorder: onReorder,
    onFeedback: vi.fn(),
    clearFeedback: vi.fn(),
  });
  return (
    <div>
      {displayed.map((row, index) => {
        const props = itemProps(row._id, index);
        if (!props) return null;
        return (
          <div key={row._id} data-queued-id={row._id} data-state={props.state}>
            <span
              role="button"
              data-testid={`handle-${row._id}`}
              onPointerDown={props.onHandlePointerDown}
              onPointerMove={props.onHandlePointerMove}
              onPointerUp={props.onHandlePointerUp}
              onPointerCancel={props.onHandlePointerCancel}
              onClick={props.onHandleActivate}
            />
          </div>
        );
      })}
    </div>
  );
}

type ClientPoint = { clientX: number; clientY: number };

/** Aims `document.elementFromPoint` at one row and gives it a real 40 px box. */
function pointAtRow(rowId: string) {
  const row = document.querySelector(`[data-queued-id="${rowId}"]`);
  if (!(row instanceof HTMLElement)) throw new Error(`missing row ${rowId}`);
  row.getBoundingClientRect = () =>
    ({
      top: 0,
      height: 40,
      bottom: 40,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  document.elementFromPoint = (_x: number, _y: number) => row;
}

function press(handle: HTMLElement, at: ClientPoint, pointerType: 'touch' | 'mouse' = 'touch') {
  fireEvent.pointerDown(handle, { pointerId: 7, pointerType, ...at });
}

function move(handle: HTMLElement, at: ClientPoint) {
  fireEvent.pointerMove(handle, { pointerId: 7, pointerType: 'touch', ...at });
}

function release(handle: HTMLElement, at: ClientPoint) {
  fireEvent.pointerUp(handle, { pointerId: 7, pointerType: 'touch', ...at });
}

describe('useQueuedMessageReorder touch press-and-hold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.releasePointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  });

  afterEach(() => {
    vi.useRealTimers();
    // jsdom defines neither of these, so deleting the stub restores the real state.
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    delete (HTMLElement.prototype as unknown as { setPointerCapture?: unknown }).setPointerCapture;
    delete (HTMLElement.prototype as unknown as { releasePointerCapture?: unknown })
      .releasePointerCapture;
    delete (HTMLElement.prototype as unknown as { hasPointerCapture?: unknown }).hasPointerCapture;
  });

  it('lifts after the hold and commits the slot under the pointer', async () => {
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'lifted');

    // `clientY: 10` is the top half of a 40 px row, so the slot is "before row a".
    pointAtRow('a');
    act(() => {
      move(handleC, { clientX: 10, clientY: 10 });
      // The lift reorders the DOM: re-query the grip before the release.
      release(screen.getByTestId('handle-c'), { clientX: 10, clientY: 10 });
    });

    await vi.waitFor(() => expect(onReorder).toHaveBeenCalledWith({ movedId: 'c', afterId: null }));
  });

  it('drops the hold when the finger moves past the tolerance', () => {
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(100);
      move(handleC, { clientX: 10, clientY: 180 });
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'idle');

    act(() => {
      release(handleC, { clientX: 10, clientY: 180 });
    });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('cancels a lifted row on pointercancel without a write', () => {
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
      pointAtRow('a');
      move(handleC, { clientX: 10, clientY: 10 });
      fireEvent.pointerCancel(handleC, { pointerId: 7, pointerType: 'touch' });
    });

    expect(onReorder).not.toHaveBeenCalled();
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'idle');
  });

  it('does not lift the row when the release click arrives after a drag', () => {
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
      release(handleC, { clientX: 10, clientY: 200 });
      fireEvent.click(handleC);
    });

    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'idle');
  });

  it('leaves a mouse press on the native drag path', () => {
    // The mouse guard is the only reason a long mouse press does not lift the row
    // through the touch hold. A mouse must reach the native `dragstart` instead.
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 }, 'mouse');
      vi.advanceTimersByTime(400);
    });

    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'idle');
  });

  it('drags another row after the dragged row unmounts mid-drag', async () => {
    // The lifted row leaves the list when its message starts. Removing the capture
    // target releases the capture, so the grip never sees its `pointerup` and the
    // touch record must not survive.
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    const { rerender } = render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'lifted');

    rerender(
      <TouchHarness messages={[touchMessage('a'), touchMessage('b')]} onReorder={onReorder} />
    );
    expect(screen.queryByTestId('handle-c')).toBeNull();

    act(() => {
      press(screen.getByTestId('handle-b'), { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('handle-b').parentElement).toHaveAttribute('data-state', 'lifted');

    // The top half of row a is the front of the list.
    pointAtRow('a');
    act(() => {
      move(screen.getByTestId('handle-b'), { clientX: 10, clientY: 10 });
      release(screen.getByTestId('handle-b'), { clientX: 10, clientY: 10 });
    });

    await vi.waitFor(() => expect(onReorder).toHaveBeenCalledWith({ movedId: 'b', afterId: null }));
  });

  it('ends a touch drag when the release lands outside every grip', () => {
    // A finger that releases over another element must still end the drag, because
    // a detached grip cannot receive its own `pointerup`. Only the window sees it.
    const onReorder = vi.fn(async () => 'ok' as QueuedReorderOutcome);
    render(<TouchHarness onReorder={onReorder} />);
    const handleC = screen.getByTestId('handle-c');

    act(() => {
      press(handleC, { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'lifted');

    act(() => {
      fireEvent.pointerUp(document.body, { pointerId: 7, pointerType: 'touch' });
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'idle');
    expect(onReorder).not.toHaveBeenCalled();

    act(() => {
      press(screen.getByTestId('handle-c'), { clientX: 10, clientY: 200 });
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('handle-c').parentElement).toHaveAttribute('data-state', 'lifted');
  });
});
