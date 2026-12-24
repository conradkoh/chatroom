import { useEffect, useMemo, useState } from 'react';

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
export type LogDimensionsStatus = 'idle' | 'pending' | 'ready' | 'failed';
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
function windowKey(f: LogFilters): string {
  return JSON.stringify([f.chatroomId, f.timeRange, f.fromMs, f.toMs]);
}
type LoadedLogs = { key: string; lines: LogLine[]; error: string | null };
type DimensionsSnapshot = { roles: string[]; harnesses: string[] };
type DimensionsRequest = { key: string; status: 'pending' | 'ready' | 'failed' };
function useDaemonLogsImpl(filters: LogFilters) {
  const { chatroomId, role, harness, timeRange, fromMs, toMs } = filters;
  const requestKey = filterKey(filters);
  const currentWindowKey = windowKey(filters);
  const range = useMemo(
    () => resolveTimeRange({ timeRange, fromMs, toMs }),
    [timeRange, fromMs, toMs]
  );
  const [dimensions, setDimensions] = useState<DimensionsSnapshot>({
    roles: [],
    harnesses: [],
  });
  const [dimensionsRequest, setDimensionsRequest] = useState<DimensionsRequest | null>(null);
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
  }, [chatroomId, role, harness, timeRange, fromMs, toMs, range]);

  useEffect(() => {
    if (!chatroomId) return;
    const key = windowKey({ chatroomId, timeRange, fromMs, toMs });
    let active = true;
    setDimensionsRequest({ key, status: 'pending' });
    void (async () => {
      try {
        const d = await fetchLogDimensions({
          chatroomId,
          fromTimestamp: range.fromMs,
          toTimestamp: range.toMs,
        });
        if (!active) return;
        if (!d.ok) {
          setDimensionsRequest({ key, status: 'failed' });
          return;
        }
        setDimensions({ roles: d.data.roles, harnesses: d.data.harnesses });
        setDimensionsRequest({ key, status: 'ready' });
      } catch {
        if (active) setDimensionsRequest({ key, status: 'failed' });
      }
    })();
    return () => {
      active = false;
    };
  }, [chatroomId, timeRange, fromMs, toMs, range]);

  const dimensionsStatus: LogDimensionsStatus = !chatroomId
    ? 'idle'
    : dimensionsRequest === null ||
        dimensionsRequest.key !== currentWindowKey ||
        dimensionsRequest.status === 'pending'
      ? 'pending'
      : dimensionsRequest.status;
  return {
    lines: chatroomId ? (current?.lines ?? []) : [],
    dimensions: chatroomId ? dimensions : { roles: [], harnesses: [] },
    dimensionsStatus,
    isLoading,
    error: chatroomId ? (current?.error ?? null) : null,
  };
}
export function useDaemonLogs(filters: LogFilters = {}) {
  return useDaemonLogsImpl(filters);
}
