// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePrecedenceOrder } from '../hooks/use-precedence-order';
import type { ApplyNotice } from '../hooks/use-precedence-order';
import type { ConnectionView, PrecedenceSetAck, PrecedenceSetInput } from '../schemas';
import { PrecedenceFeedbackStrip, PrecedenceListEditor } from './PrecedenceListEditor';

const baseModel = 'deepseek-v4.1-flash';
const model = `chatroom-local-ai-gateway/${baseModel}`;

const conn = (id: string, label: string, maskedKey: string, enabled = true): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const A = conn('a', 'Personal account', '••••aaaa');
const B = conn('b', 'Work account', '••••bbbb');
const C = conn('c', 'Spare account', '••••cccc', false);
const D = conn('d', 'Fourth account', '••••dddd');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function Harness({
  connectionIds = ['a', 'b', 'c'],
  connections = [A, B, C, D],
  availableConnections = [D],
  onSetPrecedence,
  disabled = false,
  applyInProgress = false,
  applyNotice,
}: {
  connectionIds?: string[];
  connections?: ConnectionView[];
  availableConnections?: ConnectionView[];
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>;
  disabled?: boolean;
  applyInProgress?: boolean;
  applyNotice?: ApplyNotice;
}) {
  const connectionsById = useMemo(
    () => new Map(connections.map((connection) => [connection.id, connection])),
    [connections]
  );
  const order = usePrecedenceOrder({
    model: baseModel,
    displayModel: model,
    connectionIds,
    onSetPrecedence,
    applyInProgress,
    applyNotice,
  });
  return (
    <div>
      <PrecedenceListEditor
        model={model}
        connectionsById={connectionsById}
        availableConnections={availableConnections}
        order={order}
        disabled={disabled}
      />
    </div>
  );
}

function rows(): HTMLElement[] {
  return screen.getAllByRole('listitem');
}

function fireDragOver(element: HTMLElement, clientY: number) {
  const event = new Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(element, event);
}

function stubRowRects(elements: HTMLElement[]) {
  elements.forEach((element, index) => {
    const top = 100 + index * 44;
    element.getBoundingClientRect = () =>
      ({
        top,
        left: 0,
        right: 300,
        bottom: top + 44,
        width: 300,
        height: 44,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PrecedenceListEditor', () => {
  it('renders a flat ordered list with indices, labels, disabled tag, and controls', () => {
    const onSetPrecedence = vi.fn();
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const ol = screen.getByRole('list');
    const items = within(ol).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]!.textContent).toContain('1');
    expect(items[0]!.textContent).toContain('Personal account');
    expect(items[1]!.textContent).toContain('2');
    expect(items[1]!.textContent).toContain('Work account');
    expect(items[2]!.textContent).toContain('3');
    expect(items[2]!.textContent).toContain('Spare account');
    expect(items[2]!.textContent).toContain('Disabled');

    expect(
      screen
        .getByRole('button', { name: `Move Personal account up in ${model}` })
        .getAttribute('title')
    ).toBe('Move Personal account up');
    expect(
      screen.getByRole('button', { name: `Move Personal account down in ${model}` })
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: `Move Personal account up in ${model}` })
    ).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: `Remove Spare account from ${model}` })
        .getAttribute('title')
    ).toBe('Remove Spare account');

    expect(
      (
        screen.getByRole('button', {
          name: `Move Personal account up in ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: `Move Spare account down in ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: `Move Work account up in ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);

    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });

  it('moves with keyboard immediately, shows pending, announces, restores focus, and saves', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));

    expect(onSetPrecedence).toHaveBeenCalledTimes(1);
    expect(onSetPrecedence).toHaveBeenCalledWith({
      model: baseModel,
      connectionIds: ['b', 'a', 'c'],
    });
    expect(screen.getByText('Saving order…')).toBeTruthy();
    expect(screen.getByRole('list').getAttribute('aria-busy')).toBe('true');
    for (const button of screen.getAllByRole('button', { name: /Move .* (up|down) in/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    for (const button of screen.getAllByRole('button', { name: /Remove .* from/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }

    await act(async () => {
      pending.resolve({
        ok: true,
        data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
      });
    });

    await screen.findByText('Order saved');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Personal account'),
      expect.stringContaining('Spare account'),
    ]);
    expect(screen.getByText('Work account moved to position 1 of 3')).toBeTruthy();
    const active = document.activeElement;
    expect(active).toBe(screen.getByRole('button', { name: `Move Work account down in ${model}` }));
  });

  it('focuses the moved connection up button when it is enabled', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
    });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Personal account down in ${model}` }));
    await screen.findByText('Order saved');
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: `Move Personal account up in ${model}` })
      );
    });
  });

  it('clears Order saved after 2000ms', async () => {
    vi.useFakeTimers();
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
    });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('Order saved')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText('Order saved')).toBeNull();
  });

  it('rolls back on failure and retries the attempted order', async () => {
    const onSetPrecedence = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Write failed' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
      });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const moveUp = screen.getByRole('button', { name: `Move Work account up in ${model}` });
    fireEvent.click(moveUp);
    await screen.findByText('Could not save order. Write failed');
    expect(screen.getByRole('alert').textContent).toContain('Could not save order. Write failed');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
      expect.stringContaining('Spare account'),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onSetPrecedence).toHaveBeenCalledTimes(2));
    expect(onSetPrecedence).toHaveBeenLastCalledWith({
      model: baseModel,
      connectionIds: ['b', 'a', 'c'],
    });
    await screen.findByText('Order saved');
    expect(rows()[0]!.textContent).toContain('Work account');
  });

  it('supports drag and drop with drop indicators and ordered calls', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['c', 'a', 'b'] },
    });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const items = rows();
    stubRowRects(items);
    const grip = items[2]!.querySelector('.cursor-grab') as HTMLElement;
    fireEvent.pointerDown(grip);
    expect(items[2]!.getAttribute('draggable')).toBe('true');

    fireEvent.dragStart(items[2]!);
    fireDragOver(items[0]!, 101);
    const indicator = items[0]!.querySelector('.bg-chatroom-accent');
    expect(indicator).not.toBeNull();
    expect(indicator!.className).toContain('-top-px');

    fireEvent.drop(items[0]!);
    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({
        model: baseModel,
        connectionIds: ['c', 'a', 'b'],
      });
    });
  });

  it('does not call precedence set when dropping on the same position', () => {
    const onSetPrecedence = vi.fn();
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const items = rows();
    stubRowRects(items);
    fireEvent.pointerDown(items[2]!.querySelector('.cursor-grab') as HTMLElement);
    fireEvent.dragStart(items[2]!);
    fireDragOver(items[2]!, 190);
    expect(items[2]!.querySelector('.bg-chatroom-accent')).not.toBeNull();
    fireEvent.drop(items[2]!);

    expect(onSetPrecedence).not.toHaveBeenCalled();
    expect(rows()[2]!.querySelector('.bg-chatroom-accent')).toBeNull();
  });

  it('supports dropping on the bottom half of a row with an after indicator', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['a', 'c', 'b'] },
    });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const items = rows();
    stubRowRects(items);
    fireEvent.pointerDown(items[1]!.querySelector('.cursor-grab') as HTMLElement);
    fireEvent.dragStart(items[1]!);
    fireDragOver(items[2]!, 220);
    const indicator = items[2]!.querySelector('.bg-chatroom-accent');
    expect(indicator).not.toBeNull();
    expect(indicator!.className).toContain('-bottom-px');

    fireEvent.drop(items[2]!);
    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({
        model: baseModel,
        connectionIds: ['a', 'c', 'b'],
      });
    });
  });

  it('removes a row immediately and rolls back on failure', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Remove Work account from ${model}` }));
    expect(onSetPrecedence).toHaveBeenCalledWith({
      model: baseModel,
      connectionIds: ['a', 'c'],
    });
    expect(screen.getByText('Saving order…')).toBeTruthy();
    expect(rows()).toHaveLength(2);

    await act(async () => {
      pending.resolve({
        ok: false,
        error: { code: 'internal_error', message: 'Write failed' },
      });
    });
    await screen.findByText('Could not save order. Write failed');
    expect(rows()).toHaveLength(3);
    expect(rows()[1]!.textContent).toContain('Work account');
  });

  it('removes the last row and saves an empty order', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: [] },
    });
    render(<Harness connectionIds={['c']} onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Remove Spare account from ${model}` }));
    expect(onSetPrecedence).toHaveBeenCalledWith({ model: baseModel, connectionIds: [] });
    await waitFor(() => {
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    });
    expect(screen.getByText(`Removed Spare account from ${model}.`)).toBeTruthy();
  });

  it('adds an available connection through the popover', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['a', 'b', 'c', 'd'] },
    });
    render(<Harness onSetPrecedence={onSetPrecedence} />);

    const trigger = screen.getByRole('button', { name: `Add connection to ${model}` });
    fireEvent.click(trigger);
    await screen.findByText('Fourth account');
    expect(screen.getByText('••••dddd')).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: /Fourth account/ }));
    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({
        model: baseModel,
        connectionIds: ['a', 'b', 'c', 'd'],
      });
    });
  });

  it('hides the add trigger when no connections are available', () => {
    const onSetPrecedence = vi.fn();
    render(<Harness availableConnections={[]} onSetPrecedence={onSetPrecedence} />);
    expect(screen.queryByRole('button', { name: `Add connection to ${model}` })).toBeNull();
  });

  it('keeps long labels in titles and accessible names', () => {
    const longLabel =
      'A very long connection label that exceeds eighty characters in total for testing';
    const longConn = conn('long', longLabel, '••••long');
    const onSetPrecedence = vi.fn();
    render(
      <Harness
        connectionIds={['long', 'b', 'c']}
        connections={[longConn, B, C]}
        availableConnections={[]}
        onSetPrecedence={onSetPrecedence}
      />
    );

    const up = screen.getByRole('button', { name: `Move ${longLabel} up in ${model}` });
    expect(up.getAttribute('title')).toBe(`Move ${longLabel} up`);
    const remove = screen.getByRole('button', { name: `Remove ${longLabel} from ${model}` });
    expect(remove.getAttribute('title')).toBe(`Remove ${longLabel}`);
    expect(screen.getByText(longLabel).getAttribute('title')).toBe(longLabel);
  });

  it('updates on an external order refresh with feedback, moved-row highlight, announcement, and timeout', () => {
    vi.useFakeTimers();
    const onSetPrecedence = vi.fn();
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);

    rerender(<Harness connectionIds={['b', 'c', 'a']} onSetPrecedence={onSetPrecedence} />);

    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Spare account'),
      expect.stringContaining('Personal account'),
    ]);
    expect(screen.getByText('Order updated automatically')).toBeTruthy();
    expect(screen.getByText('Order updated automatically').querySelector('svg')).toBeTruthy();
    expect(screen.getByText(`Precedence order updated automatically for ${model}.`)).toBeTruthy();

    const movedRow = rows()[2]!;
    expect(movedRow.getAttribute('data-auto-moved')).toBe('true');
    expect(movedRow.className).toContain('bg-chatroom-bg-hover');
    expect(rows()[0]!.getAttribute('data-auto-moved')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(rows()[2]!.getAttribute('data-auto-moved')).toBeNull();
    expect(rows()[2]!.className).not.toContain('bg-chatroom-bg-hover');
  });

  it('shows no auto feedback when the prop order is unchanged or matches the display order', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);

    rerender(<Harness connectionIds={['a', 'b', 'c']} onSetPrecedence={onSetPrecedence} />);
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(screen.queryByText(/updated automatically/)).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();
  });

  it('clears auto feedback and highlight when a manual move starts and saves the manual order', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
    });
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);
    rerender(<Harness connectionIds={['b', 'c', 'a']} onSetPrecedence={onSetPrecedence} />);
    expect(screen.getByText('Order updated automatically')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `Move Personal account up in ${model}` }));

    expect(onSetPrecedence).toHaveBeenCalledWith({
      model: baseModel,
      connectionIds: ['b', 'a', 'c'],
    });
    expect(screen.getByText('Saving order…')).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();

    await screen.findByText('Order saved');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Personal account'),
      expect.stringContaining('Spare account'),
    ]);
    expect(screen.queryByText('Order updated automatically')).toBeNull();
  });

  it('locks all editor controls and drag while disabled, then resumes', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = render(<Harness disabled onSetPrecedence={onSetPrecedence} />);

    const list = screen.getByRole('list');
    expect(list.getAttribute('aria-disabled')).toBe('true');
    for (const button of screen.getAllByRole('button', { name: /Move .* (up|down) in/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    for (const button of screen.getAllByRole('button', { name: /Remove .* from/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    expect(
      (
        screen.getByRole('button', {
          name: `Add connection to ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    const items = rows();
    stubRowRects(items);
    const grip = items[2]!.querySelector('.cursor-grab') as HTMLElement;
    fireEvent.pointerDown(grip);
    expect(items[2]!.getAttribute('draggable')).toBe('false');
    fireEvent.dragStart(items[2]!);
    fireDragOver(items[0]!, 101);
    fireEvent.drop(items[0]!);
    expect(onSetPrecedence).not.toHaveBeenCalled();

    rerender(<Harness disabled={false} onSetPrecedence={onSetPrecedence} />);
    expect(screen.getByRole('list').getAttribute('aria-disabled')).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: `Move Work account up in ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
    expect(
      (
        screen.getByRole('button', {
          name: `Add connection to ${model}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });

  it('renders applied feedback without a live region and clears it after 3000ms', () => {
    vi.useFakeTimers();
    const onSetPrecedence = vi.fn();
    const sourceModel = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);
    rerender(<Harness applyNotice={{ nonce: 1, sourceModel }} onSetPrecedence={onSetPrecedence} />);

    const text = screen.getByText(`Precedence applied from ${sourceModel}`);
    expect(text.closest('[role="status"]')).toBeNull();
    expect(text.closest('[aria-live]')).toBeNull();
    expect(text.parentElement?.querySelector('svg')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByText(`Precedence applied from ${sourceModel}`)).toBeNull();
  });

  it('replaces automatic bump feedback with applied feedback and clears the moved-row highlight', () => {
    const onSetPrecedence = vi.fn();
    const sourceModel = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);

    rerender(<Harness connectionIds={['b', 'c', 'a']} onSetPrecedence={onSetPrecedence} />);
    expect(screen.getByText('Order updated automatically')).toBeTruthy();
    expect(rows()[2]!.getAttribute('data-auto-moved')).toBe('true');

    rerender(
      <Harness
        connectionIds={['b', 'c', 'a']}
        applyNotice={{ nonce: 1, sourceModel }}
        onSetPrecedence={onSetPrecedence}
      />
    );
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(screen.getByText(`Precedence applied from ${sourceModel}`)).toBeTruthy();
    expect(rows()[2]!.getAttribute('data-auto-moved')).toBeNull();
    expect(rows()[2]!.className).not.toContain('bg-chatroom-bg-hover');
  });

  it('disables the error Retry button when disabled is true', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'Write failed' },
    });
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));
    await screen.findByText('Could not save order. Write failed');
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      false
    );

    rerender(<Harness disabled onSetPrecedence={onSetPrecedence} />);
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('syncs external prop updates silently while apply is in progress', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = render(<Harness applyInProgress onSetPrecedence={onSetPrecedence} />);

    rerender(
      <Harness applyInProgress connectionIds={['b', 'c', 'a']} onSetPrecedence={onSetPrecedence} />
    );

    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Spare account'),
      expect.stringContaining('Personal account'),
    ]);
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();
    expect(screen.queryByText(/Precedence order updated automatically/)).toBeNull();
  });

  it('ignores edits while apply is in progress and resumes afterwards', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
    });
    const { rerender } = render(<Harness applyInProgress onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));
    expect(onSetPrecedence).not.toHaveBeenCalled();
    expect(screen.queryByText('Saving order…')).toBeNull();

    rerender(<Harness applyInProgress={false} onSetPrecedence={onSetPrecedence} />);
    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));
    expect(onSetPrecedence).toHaveBeenCalledWith({
      model: baseModel,
      connectionIds: ['b', 'a', 'c'],
    });
    await screen.findByText('Order saved');
  });

  it('renders the applied feedback strip branch with a success icon and no live role', () => {
    const html = (
      <PrecedenceFeedbackStrip
        feedback={{ kind: 'applied', sourceModel: 'chatroom-local-ai-gateway/m1' }}
        onRetry={() => {}}
      />
    );
    const { container } = render(html);
    expect(container.textContent).toContain('Precedence applied from chatroom-local-ai-gateway/m1');
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[aria-live]')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('waits for a pending manual save before syncing an external order and then shows auto feedback', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    const { rerender } = render(<Harness onSetPrecedence={onSetPrecedence} />);

    fireEvent.click(screen.getByRole('button', { name: `Move Work account up in ${model}` }));
    expect(screen.getByText('Saving order…')).toBeTruthy();

    rerender(<Harness connectionIds={['c', 'a', 'b']} onSetPrecedence={onSetPrecedence} />);
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Personal account'),
      expect.stringContaining('Spare account'),
    ]);
    expect(screen.queryByText('Order updated automatically')).toBeNull();

    await act(async () => {
      pending.resolve({
        ok: true,
        data: { model: baseModel, connectionIds: ['b', 'a', 'c'] },
      });
    });

    await screen.findByText('Order updated automatically');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Spare account'),
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(rows()[2]!.getAttribute('data-auto-moved')).toBe('true');
    expect(rows()[2]!.className).toContain('bg-chatroom-bg-hover');
    expect(screen.getByText(`Precedence order updated automatically for ${model}.`)).toBeTruthy();
  });
});
