// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDaemonLogs, type LogFilters } from './use-daemon-logs';
import type { LogLine, LogsDimensionsAck, LogsHistoryAck } from '../api/types';

const socket = vi.hoisted(() => ({
  fetchLogDimensions: vi.fn(),
  fetchLogHistory: vi.fn(),
  subscribeLogStream: vi.fn(),
}));
vi.mock('../lib/socket', () => socket);

const line = (message: string, role = 'prime'): LogLine => ({
  id: 1,
  timestamp: Date.now(),
  level: 'info',
  source: 'harness:opencode',
  message,
  metadata: { chatroomId: 'room-a', role, harness: 'opencode' },
});

const historyOk = (messages: string[]): LogsHistoryAck => ({
  ok: true,
  data: { entries: messages.map((message) => line(message)) },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type DimensionsInput = { chatroomId: string; fromTimestamp: number; toTimestamp: number };

function lastDimensionsInput(): DimensionsInput {
  return socket.fetchLogDimensions.mock.calls.at(-1)?.[0] as DimensionsInput;
}

function lastHistoryInput(): { fromTimestamp: number; toTimestamp: number } {
  return socket.fetchLogHistory.mock.calls.at(-1)?.[0] as {
    fromTimestamp: number;
    toTimestamp: number;
  };
}

describe('useDaemonLogs', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    socket.fetchLogDimensions.mockReset().mockResolvedValue({
      ok: true,
      data: { roles: ['prime'], harnesses: ['opencode'] },
    });
    socket.fetchLogHistory.mockReset();
    socket.subscribeLogStream.mockReset().mockReturnValue(() => {});
  });

  it('reports loading from the first render until the history settles', async () => {
    const history = deferred<LogsHistoryAck>();
    socket.fetchLogHistory.mockReturnValue(history.promise);
    const { result } = renderHook(() => useDaemonLogs({ chatroomId: 'room-a', timeRange: '1h' }));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.lines).toEqual([]);

    await act(async () => {
      history.resolve(historyOk(['one']));
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['one']);
    expect(result.current.error).toBeNull();
  });

  it('renders history lines while the choice read is still pending', async () => {
    const dimensions = deferred<LogsDimensionsAck>();
    socket.fetchLogDimensions.mockReset().mockReturnValue(dimensions.promise);
    const history = deferred<LogsHistoryAck>();
    socket.fetchLogHistory.mockReset().mockReturnValue(history.promise);
    const { result } = renderHook(() => useDaemonLogs({ chatroomId: 'room-a', timeRange: '1h' }));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.dimensionsStatus).toBe('pending');

    await act(async () => {
      history.resolve(historyOk(['one']));
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['one']);
    expect(result.current.error).toBeNull();
    expect(result.current.dimensionsStatus).toBe('pending');

    await act(async () => {
      dimensions.resolve({ ok: true, data: { roles: ['prime'], harnesses: ['opencode'] } });
    });
    await waitFor(() => expect(result.current.dimensionsStatus).toBe('ready'));
    expect(result.current.dimensions).toEqual({ roles: ['prime'], harnesses: ['opencode'] });
  });

  it('reports loading again while a changed filter loads and hides the old lines', async () => {
    socket.fetchLogHistory.mockResolvedValueOnce(historyOk(['one']));
    const second = deferred<LogsHistoryAck>();
    socket.fetchLogHistory.mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(
      ({ filters }: { filters: LogFilters }) => useDaemonLogs(filters),
      { initialProps: { filters: { chatroomId: 'room-a', timeRange: '1h' } } }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    rerender({ filters: { chatroomId: 'room-a', timeRange: '1h', role: 'prime' } });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.lines).toEqual([]);

    await act(async () => {
      second.resolve(historyOk(['two']));
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['two']);
  });

  it('reports the error for the failed filters and clears it for a new filter', async () => {
    socket.fetchLogHistory.mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'boom' },
    });
    const { result, rerender } = renderHook(
      ({ filters }: { filters: LogFilters }) => useDaemonLogs(filters),
      { initialProps: { filters: { chatroomId: 'room-a', timeRange: '1h' } } }
    );
    await waitFor(() => expect(result.current.error).toBe('boom'));
    expect(result.current.isLoading).toBe(false);

    const second = deferred<LogsHistoryAck>();
    socket.fetchLogHistory.mockReset().mockReturnValue(second.promise);
    rerender({ filters: { chatroomId: 'room-a', timeRange: '1h', role: 'prime' } });

    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      second.resolve(historyOk(['two']));
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it('loads once per real filter change', async () => {
    socket.fetchLogHistory.mockResolvedValue(historyOk(['one']));
    const { result, rerender } = renderHook(
      ({ filters }: { filters: LogFilters }) => useDaemonLogs(filters),
      { initialProps: { filters: { chatroomId: 'room-a', timeRange: '1h' } } }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(socket.fetchLogHistory).toHaveBeenCalledTimes(1);

    rerender({ filters: { chatroomId: 'room-a', timeRange: '1h' } });
    await act(async () => {});
    expect(socket.fetchLogHistory).toHaveBeenCalledTimes(1);

    rerender({ filters: { chatroomId: 'room-a', timeRange: '1h', role: 'prime' } });
    await waitFor(() => expect(socket.fetchLogHistory).toHaveBeenCalledTimes(2));
    expect(socket.fetchLogHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ chatroomId: 'room-a', role: 'prime' })
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });

  it('refreshes choices on chatroom or time-window change only with matching bounds', async () => {
    socket.fetchLogHistory.mockResolvedValue(historyOk(['one']));
    const { result, rerender } = renderHook(
      ({ filters }: { filters: LogFilters }) => useDaemonLogs(filters),
      { initialProps: { filters: { chatroomId: 'room-a', timeRange: '1h' } } }
    );
    await waitFor(() => expect(result.current.dimensionsStatus).toBe('ready'));
    expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(1);
    expect(lastDimensionsInput()).toEqual({
      chatroomId: 'room-a',
      fromTimestamp: lastHistoryInput().fromTimestamp,
      toTimestamp: lastHistoryInput().toTimestamp,
    });

    rerender({ filters: { chatroomId: 'room-a', timeRange: '1h', role: 'prime' } });
    await waitFor(() => expect(socket.fetchLogHistory).toHaveBeenCalledTimes(2));
    expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(1);
    expect(result.current.dimensionsStatus).toBe('ready');
    expect(result.current.dimensions).toEqual({ roles: ['prime'], harnesses: ['opencode'] });

    rerender({
      filters: { chatroomId: 'room-a', timeRange: '1h', role: 'prime', harness: 'opencode' },
    });
    await waitFor(() => expect(socket.fetchLogHistory).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(1);

    rerender({ filters: { chatroomId: 'room-a', timeRange: '3h' } });
    await waitFor(() => expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(2));
    expect(lastDimensionsInput()).toEqual({
      chatroomId: 'room-a',
      fromTimestamp: lastHistoryInput().fromTimestamp,
      toTimestamp: lastHistoryInput().toTimestamp,
    });

    rerender({ filters: { chatroomId: 'room-b', timeRange: '3h' } });
    await waitFor(() => expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(3));
    expect(lastDimensionsInput()).toEqual({
      chatroomId: 'room-b',
      fromTimestamp: lastHistoryInput().fromTimestamp,
      toTimestamp: lastHistoryInput().toTimestamp,
    });
  });

  it('keeps the last choices and lines when the choice read fails', async () => {
    socket.fetchLogDimensions
      .mockReset()
      .mockResolvedValueOnce({
        ok: true,
        data: { roles: ['prime'], harnesses: ['opencode'] },
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'dimensions failed' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { roles: ['new-role'], harnesses: ['opencode'] },
      });
    socket.fetchLogHistory.mockResolvedValue(historyOk(['one']));
    const { result, rerender } = renderHook(
      ({ filters }: { filters: LogFilters }) => useDaemonLogs(filters),
      { initialProps: { filters: { chatroomId: 'room-a', timeRange: '1h' } } }
    );
    await waitFor(() => expect(result.current.dimensionsStatus).toBe('ready'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['one']);

    rerender({ filters: { chatroomId: 'room-a', timeRange: '3h' } });
    await waitFor(() => expect(result.current.dimensionsStatus).toBe('failed'));
    expect(result.current.dimensions).toEqual({ roles: ['prime'], harnesses: ['opencode'] });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['one']);
    expect(result.current.error).toBeNull();

    rerender({ filters: { chatroomId: 'room-a', timeRange: '1d' } });
    await waitFor(() => expect(result.current.dimensionsStatus).toBe('ready'));
    expect(result.current.dimensions).toEqual({ roles: ['new-role'], harnesses: ['opencode'] });
    expect(socket.fetchLogDimensions).toHaveBeenCalledTimes(3);
  });

  it('treats a thrown choice read as failed and keeps history independent', async () => {
    socket.fetchLogDimensions.mockReset().mockRejectedValue(new Error('socket down'));
    socket.fetchLogHistory.mockResolvedValue(historyOk(['one']));
    const { result } = renderHook(() => useDaemonLogs({ chatroomId: 'room-a', timeRange: '1h' }));

    await waitFor(() => expect(result.current.dimensionsStatus).toBe('failed'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lines.map((entry) => entry.message)).toEqual(['one']);
    expect(result.current.error).toBeNull();
    expect(result.current.dimensions).toEqual({ roles: [], harnesses: [] });
  });

  it('does not load when no chatroom is selected', () => {
    const { result } = renderHook(() => useDaemonLogs({ timeRange: '1h' }));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.lines).toEqual([]);
    expect(result.current.dimensionsStatus).toBe('idle');
    expect(socket.fetchLogHistory).not.toHaveBeenCalled();
    expect(socket.fetchLogDimensions).not.toHaveBeenCalled();
  });
});
