import { useEffect, useRef, useState } from 'react';

import { formatTrafficOutcome } from '../format';
import type { TrafficEntryView, TrafficSummaryView } from '../schemas';

const TRAFFIC_ANNOUNCEMENT_DELAY_MS = 1500;

type PendingAnnouncement = {
  count: number;
  latest: TrafficEntryView | null;
};

export function useTrafficAnnouncement(input: {
  visible: boolean;
  summary: TrafficSummaryView | undefined;
  recent: readonly TrafficEntryView[];
}): string {
  const { visible, summary, recent } = input;
  const [announcement, setAnnouncement] = useState('');
  const seenIdsRef = useRef<Set<string>>(new Set());
  const seededRef = useRef(false);
  const pendingRef = useRef<PendingAnnouncement>({ count: 0, latest: null });
  const timerRef = useRef<number | null>(null);
  const summaryRef = useRef<TrafficSummaryView | undefined>(summary);
  summaryRef.current = summary;

  useEffect(() => {
    if (!visible) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingRef.current = { count: 0, latest: null };
      seenIdsRef.current = new Set();
      seededRef.current = false;
      setAnnouncement('');
      return;
    }
    if (!seededRef.current) {
      seenIdsRef.current = new Set(recent.map((entry) => entry.id));
      seededRef.current = true;
      return;
    }
    const unseen = recent.filter((entry) => !seenIdsRef.current.has(entry.id));
    if (unseen.length === 0) return;
    for (const entry of unseen) seenIdsRef.current.add(entry.id);
    pendingRef.current.count += unseen.length;
    pendingRef.current.latest = unseen[0] ?? pendingRef.current.latest;
    if (timerRef.current !== null) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const { count, latest } = pendingRef.current;
      pendingRef.current = { count: 0, latest: null };
      const currentSummary = summaryRef.current;
      if (!latest || !currentSummary) return;
      const outcome = formatTrafficOutcome(latest.outcome);
      const total = currentSummary.total;
      setAnnouncement(
        count === 1
          ? `New gateway request: ${outcome} for ${latest.model}. Total requests ${total}.`
          : `${count} new gateway requests. Latest: ${outcome} for ${latest.model}. Total requests ${total}.`
      );
    }, TRAFFIC_ANNOUNCEMENT_DELAY_MS);
  }, [recent, visible]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    []
  );

  return visible ? announcement : '';
}
