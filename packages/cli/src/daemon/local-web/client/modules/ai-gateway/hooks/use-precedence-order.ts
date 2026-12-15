import { useCallback, useEffect, useRef, useState } from 'react';

import type { SocketAck } from '@/api/types';

export type PrecedenceFeedback =
  { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string } | null;

export type PrecedenceFocus = { connectionId: string; preferred: 'up' | 'down' };

type PrecedenceAck = SocketAck<{ model: string; connectionIds: string[] }>;

type SetPrecedence = (input: { model: string; connectionIds: string[] }) => Promise<PrecedenceAck>;

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function usePrecedenceOrder(input: {
  model: string;
  connectionIds: string[];
  onSetPrecedence: SetPrecedence;
}): {
  displayIds: string[];
  pending: boolean;
  feedback: PrecedenceFeedback;
  commit: (
    nextIds: string[],
    focus?: PrecedenceFocus,
    successAnnouncement?: string
  ) => Promise<void>;
  retry: () => Promise<void>;
  announcement: string;
  focusRequest: PrecedenceFocus | null;
  clearFocusRequest: () => void;
} {
  const { model, connectionIds, onSetPrecedence } = input;
  const [displayIds, setDisplayIdsState] = useState<string[]>(connectionIds);
  const displayIdsRef = useRef<string[]>(connectionIds);
  const setDisplayIds = useCallback((next: string[]) => {
    displayIdsRef.current = next;
    setDisplayIdsState(next);
  }, []);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [feedback, setFeedback] = useState<PrecedenceFeedback>(null);
  const attemptedIdsRef = useRef<string[] | null>(null);
  const attemptedFocusRef = useRef<PrecedenceFocus | null>(null);
  const attemptedAnnouncementRef = useRef<string | undefined>(undefined);
  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState<PrecedenceFocus | null>(null);
  const clearFocusRequest = useCallback(() => setFocusRequest(null), []);
  const confirmedIdsRef = useRef<string[]>(connectionIds);
  confirmedIdsRef.current = connectionIds;
  const previousPropOrderRef = useRef<string[]>(connectionIds);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pending) return;
    const propOrderChanged = !sameOrder(previousPropOrderRef.current, connectionIds);
    previousPropOrderRef.current = connectionIds;
    if (propOrderChanged && !sameOrder(connectionIds, displayIdsRef.current)) {
      setDisplayIds(connectionIds);
    }
  }, [connectionIds, pending, setDisplayIds]);

  const commit = useCallback(
    async (nextIds: string[], focus?: PrecedenceFocus, successAnnouncement?: string) => {
      if (pendingRef.current) return;
      if (sameOrder(nextIds, displayIdsRef.current)) return;

      pendingRef.current = true;
      setPending(true);
      attemptedIdsRef.current = nextIds;
      attemptedFocusRef.current = focus ?? null;
      attemptedAnnouncementRef.current = successAnnouncement;
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      setFeedback({ kind: 'saving' });
      setDisplayIds(nextIds);

      let ack: PrecedenceAck;
      try {
        ack = await onSetPrecedence({ model, connectionIds: nextIds });
      } catch (error) {
        ack = {
          ok: false,
          error: {
            code: 'internal_error',
            message: error instanceof Error ? error.message : 'Request failed',
          },
        };
      }

      if (!activeRef.current) return;
      pendingRef.current = false;
      setPending(false);

      if (ack.ok) {
        setDisplayIds(ack.data.connectionIds);
        setFeedback({ kind: 'saved' });
        if (successAnnouncement !== undefined) setAnnouncement(successAnnouncement);
        if (focus) setFocusRequest(focus);
        savedTimerRef.current = setTimeout(() => {
          savedTimerRef.current = null;
          if (!activeRef.current) return;
          setFeedback((prev) => (prev?.kind === 'saved' ? null : prev));
        }, 2000);
      } else {
        setDisplayIds(confirmedIdsRef.current);
        setFeedback({ kind: 'error', message: `Could not save order. ${ack.error.message}` });
      }
    },
    [model, onSetPrecedence, setDisplayIds]
  );

  const retry = useCallback(async () => {
    const ids = attemptedIdsRef.current;
    if (!ids) return;
    await commit(ids, attemptedFocusRef.current ?? undefined, attemptedAnnouncementRef.current);
  }, [commit]);

  return {
    displayIds,
    pending,
    feedback,
    commit,
    retry,
    announcement,
    focusRequest,
    clearFocusRequest,
  };
}

export type PrecedenceOrder = ReturnType<typeof usePrecedenceOrder>;
