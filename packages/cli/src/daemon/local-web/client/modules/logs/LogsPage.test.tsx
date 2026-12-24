// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LogsPage } from './LogsPage';

import type { LogsDimensionsAck, LogsHistoryAck } from '@/api/types';

const socket = vi.hoisted(() => ({
  fetchLogDimensions: vi.fn(),
  fetchLogHistory: vi.fn(),
  subscribeLogStream: vi.fn(),
}));
vi.mock('@/lib/socket', () => socket);
vi.mock('@/hooks/use-chatrooms', () => ({
  useChatrooms: () => ({
    data: [
      { id: 'room-a', displayName: 'Room A' },
      { id: 'room-b', displayName: 'Room B' },
    ],
    isLoading: false,
    isError: false,
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const historyWith = (message: string): LogsHistoryAck => ({
  ok: true,
  data: {
    entries: [
      {
        id: 1,
        timestamp: Date.now(),
        level: 'info',
        source: 'harness:opencode',
        message,
        metadata: { chatroomId: 'room-a', role: 'old-role', harness: 'opencode' },
      },
    ],
  },
});

const emptyHistory: LogsHistoryAck = { ok: true, data: { entries: [] } };

describe('LogsPage', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
    window.history.replaceState(null, '', '/?chatroomId=room-a&role=old-role');
    socket.fetchLogDimensions.mockReset();
    socket.fetchLogHistory.mockReset();
    socket.subscribeLogStream.mockReset().mockReturnValue(() => {});
  });

  it('renders lines while choices are pending and keeps the active role across window changes', async () => {
    const firstDimensions = deferred<LogsDimensionsAck>();
    socket.fetchLogDimensions
      .mockReturnValueOnce(firstDimensions.promise)
      .mockResolvedValue({ ok: true, data: { roles: ['new-role'], harnesses: ['opencode'] } });
    socket.fetchLogHistory
      .mockResolvedValueOnce(historyWith('first line'))
      .mockResolvedValueOnce(emptyHistory)
      .mockResolvedValueOnce(emptyHistory);

    render(<LogsPage />);

    expect(await screen.findByText('first line')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Role' }).textContent).toBe('old-role');
    expect(screen.queryByText('Filter choices did not refresh')).toBeNull();
    expect(screen.queryByText('Failed to load logs')).toBeNull();

    await act(async () => {
      firstDimensions.resolve({
        ok: true,
        data: { roles: ['new-role'], harnesses: ['opencode'] },
      });
    });

    const roleTrigger = screen.getByRole('button', { name: 'Role' });
    fireEvent.click(roleTrigger);
    const pinnedOptions = await screen.findAllByRole('option');
    expect(pinnedOptions.map((option) => option.textContent)).toEqual([
      'All roles',
      'old-role · no logs in this time range',
      'new-role',
    ]);
    fireEvent.click(roleTrigger);

    fireEvent.click(screen.getByRole('button', { name: 'Filter by time range' }));
    const dimensionsBeforeWindow = socket.fetchLogDimensions.mock.calls.length;
    fireEvent.click(await screen.findByRole('option', { name: 'Last 3 hours' }));

    await waitFor(() => expect(socket.fetchLogHistory).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(socket.fetchLogDimensions.mock.calls.length).toBe(dimensionsBeforeWindow + 1)
    );
    const windowHistory = socket.fetchLogHistory.mock.calls[1]?.[0] as {
      role?: string;
      fromTimestamp: number;
      toTimestamp: number;
    };
    expect(windowHistory.role).toBe('old-role');
    expect(new URLSearchParams(window.location.search).get('role')).toBe('old-role');
    expect(new URLSearchParams(window.location.search).get('timeRange')).toBe('3h');
    expect(socket.fetchLogDimensions.mock.calls[1]?.[0]).toEqual({
      chatroomId: 'room-a',
      fromTimestamp: windowHistory.fromTimestamp,
      toTimestamp: windowHistory.toTimestamp,
    });

    const emptyState = await screen.findByRole('status');
    expect(within(emptyState).getByText('No logs in this time range')).toBeTruthy();
    expect(within(emptyState).getByText('old-role')).toBeTruthy();
    expect(within(emptyState).getByRole('button', { name: 'Clear role filter' })).toBeTruthy();

    const dimensionsBeforeRoleChange = socket.fetchLogDimensions.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Role' }));
    fireEvent.click(await screen.findByRole('option', { name: 'new-role' }));

    await waitFor(() => expect(socket.fetchLogHistory).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(socket.fetchLogDimensions.mock.calls.length).toBe(dimensionsBeforeRoleChange);
    expect((socket.fetchLogHistory.mock.calls[2]?.[0] as { role?: string }).role).toBe('new-role');
    expect(new URLSearchParams(window.location.search).get('role')).toBe('new-role');
  });

  it('shows the choice failure notice with the lines kept and hides it on the next window change', async () => {
    const secondDimensions = deferred<LogsDimensionsAck>();
    socket.fetchLogDimensions
      .mockResolvedValueOnce({ ok: true, data: { roles: ['old-role'], harnesses: ['opencode'] } })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'failed' },
      })
      .mockReturnValueOnce(secondDimensions.promise);
    socket.fetchLogHistory.mockResolvedValue(historyWith('kept line'));

    render(<LogsPage />);

    expect(await screen.findByText('kept line')).toBeTruthy();
    expect(screen.queryByText('Filter choices did not refresh')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filter by time range' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Last 3 hours' }));
    expect(await screen.findByText('Filter choices did not refresh')).toBeTruthy();
    expect(screen.getByText('kept line')).toBeTruthy();
    expect(screen.queryByText('Failed to load logs')).toBeNull();
    expect(screen.getByRole('button', { name: 'Role' }).textContent).toBe('old-role');

    fireEvent.click(screen.getByRole('button', { name: 'Filter by time range' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Last 1 day' }));
    await waitFor(() => expect(screen.queryByText('Filter choices did not refresh')).toBeNull());
    await act(async () => {
      secondDimensions.resolve({
        ok: true,
        data: { roles: ['old-role'], harnesses: ['opencode'] },
      });
    });
    await waitFor(() => expect(screen.queryByText('Filter choices did not refresh')).toBeNull());
    expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(3);
  });
});
