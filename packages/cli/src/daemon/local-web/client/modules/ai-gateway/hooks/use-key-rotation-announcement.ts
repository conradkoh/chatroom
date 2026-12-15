import { useEffect, useRef, useState } from 'react';

import { formatKeyRotationOutcome } from '../format';
import type { KeyRotationEventView, KeyRotationView } from '../schemas';

const ROTATION_ANNOUNCEMENT_DELAY_MS = 1500;

type PendingAnnouncement = {
  count: number;
  latest: KeyRotationEventView | null;
};

function rotationMessage(event: KeyRotationEventView): string {
  const base = `${event.connectionLabel} moved to the bottom for ${event.model}.`;
  if (event.retryTargetLabel) {
    return `${base} Retried on ${event.retryTargetLabel}: ${formatKeyRotationOutcome(event.outcome)}.`;
  }
  return `${base} No next connection.`;
}

export function useKeyRotationAnnouncement(input: {
  visible: boolean;
  keyRotations: KeyRotationView | undefined;
}): string {
  const { visible, keyRotations } = input;
  const [announcement, setAnnouncement] = useState('');
  const seenIdsRef = useRef<Set<string>>(new Set());
  const seededRef = useRef(false);
  const pendingRef = useRef<PendingAnnouncement>({ count: 0, latest: null });
  const timerRef = useRef<number | null>(null);
  const recent = keyRotations?.recent;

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
    if (!recent) return;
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
      if (!latest) return;
      const body = rotationMessage(latest);
      setAnnouncement(
        count === 1 ? `Key rotation: ${body}` : `${count} key rotations. Latest: ${body}`
      );
    }, ROTATION_ANNOUNCEMENT_DELAY_MS);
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
