import { useEffect, useState } from 'react';

import type { LogLine } from '../api/types';
import { getLogChatroomId, getLogHarness, getLogRole } from '../lib/log-line';
import { resolveTimeRange } from '../lib/log-time-range';
import { fetchLogDimensions, fetchLogHistory, subscribeLogStream } from '../lib/socket';

export type LogFilters = {
  chatroomId?: string | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  timeRange?: '1h' | '3h' | '1d' | 'custom' | undefined;
  fromMs?: number | undefined;
  toMs?: number | undefined;
};
function matches(line: LogLine, f: LogFilters) {
  const range = resolveTimeRange(f);
  return (
    line.timestamp >= range.fromMs &&
    line.timestamp <= range.toMs &&
    getLogChatroomId(line) === f.chatroomId &&
    (!f.role || getLogRole(line) === f.role) &&
    (!f.harness || getLogHarness(line) === f.harness)
  );
}
function filterKey(f: LogFilters): string {
  return JSON.stringify([f.chatroomId, f.role, f.harness, f.timeRange, f.fromMs, f.toMs]);
}
type LoadedLogs = { key: string; lines: LogLine[]; error: string | null };
function useDaemonLogsImpl(filters: LogFilters) {
  const { chatroomId, role, harness, timeRange, fromMs, toMs } = filters;
  const requestKey = filterKey(filters);
  const [dimensions, setDimensions] = useState({
    roles: [] as string[],
    harnesses: [] as string[],
  });
  const [loaded, setLoaded] = useState<LoadedLogs | null>(null);
  const isLoading = Boolean(chatroomId) && loaded?.key !== requestKey;
  const current = loaded?.key === requestKey ? loaded : null;
  useEffect(() => {
    if (!chatroomId) {
      return;
    }
    const activeFilters: LogFilters = { chatroomId, role, harness, timeRange, fromMs, toMs };
    const activeKey = filterKey(activeFilters);
    let active = true;
    let unsub: (() => void) | undefined;
    void (async () => {
      try {
        const d = await fetchLogDimensions(chatroomId);
        if (!active) return;
        if (d.ok) setDimensions(d.data);
        const range = resolveTimeRange(activeFilters);
        const h = await fetchLogHistory({
          chatroomId,
          role,
          harness,
          fromTimestamp: range.fromMs,
          toTimestamp: range.toMs,
          limit: 500,
        });
        if (!h.ok) throw new Error(h.error.message);
        if (!active) return;
        setLoaded({
          key: activeKey,
          lines: h.data.entries.filter((line) => matches(line, activeFilters)),
          error: null,
        });
        unsub = subscribeLogStream((l) => {
          if (!matches(l, activeFilters)) return;
          setLoaded((prev) =>
            prev?.key === activeKey ? { ...prev, lines: [...prev.lines, l] } : prev
          );
        });
      } catch (e) {
        if (active)
          setLoaded({
            key: activeKey,
            lines: [],
            error: e instanceof Error ? e.message : 'Failed to load logs',
          });
      }
    })();
    return () => {
      active = false;
      unsub?.();
    };
  }, [chatroomId, role, harness, timeRange, fromMs, toMs]);
  return {
    lines: chatroomId ? (current?.lines ?? []) : [],
    dimensions: chatroomId ? dimensions : { roles: [], harnesses: [] },
    isLoading,
    error: chatroomId ? (current?.error ?? null) : null,
  };
}
export function useDaemonLogs(filters: LogFilters = {}) {
  return useDaemonLogsImpl(filters);
}
