// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDaemonLogs, type LogFilters } from './use-daemon-logs';
import type { LogLine, LogsHistoryAck } from '../api/types';

const socket = vi.hoisted(() => ({
  fetchLogDimensions: vi.fn(),
  fetchLogHistory: vi.fn(),
  subscribeLogStream: vi.fn(),
}));
vi.mock('../lib/socket', () => socket);

const line = (message: string): LogLine => ({
  id: 1,
  timestamp: Date.now(),
  level: 'info',
  source: 'harness:opencode',
  message,
  metadata: { chatroomId: 'room-a', role: 'prime', harness: 'opencode' },
});

const historyOk = (messages: string[]): LogsHistoryAck => ({
  ok: true,
  data: { entries: messages.map(line) },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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
    expect(result.current.isLoading).toBe(false);
  });
});
