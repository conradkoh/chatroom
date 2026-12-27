import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { toSocketFailure } from '../api';
import type { PrecedenceSetAck, PrecedenceSetInput } from '../schemas';

export type PrecedenceFeedback =
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'auto' }
  | { kind: 'applied'; sourceModel: string }
  | { kind: 'error'; message: string }
  | null;

export type ApplyNotice = { nonce: number; sourceModel: string };

export type PrecedenceFocus = { connectionId: string };

type SetPrecedence = (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>;

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a);
  return b.every((id) => ids.has(id));
}

export function usePrecedenceOrder(input: {
  model: string;
  displayModel?: string | undefined;
  connectionIds: string[];
  onSetPrecedence: SetPrecedence;
  applyInProgress?: boolean | undefined;
  applyNotice?: ApplyNotice | undefined;
}): {
  displayIds: string[];
  pending: boolean;
  feedback: PrecedenceFeedback;
  autoMovedId: string | null;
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
  const {
    model,
    displayModel,
    connectionIds,
    onSetPrecedence,
    applyInProgress = false,
    applyNotice,
  } = input;
  const applyInProgressRef = useRef(applyInProgress);
  applyInProgressRef.current = applyInProgress;
  const [displayIds, setDisplayIdsState] = useState<string[]>(connectionIds);
  const displayIdsRef = useRef<string[]>(connectionIds);
  const setDisplayIds = useCallback((next: string[]) => {
    displayIdsRef.current = next;
    setDisplayIdsState(next);
  }, []);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [feedback, setFeedback] = useState<PrecedenceFeedback>(null);
  const [autoMovedId, setAutoMovedId] = useState<string | null>(null);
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
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAppliedNonceRef = useRef<number | null>(applyNotice?.nonce ?? null);
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (appliedTimerRef.current !== null) {
        clearTimeout(appliedTimerRef.current);
        appliedTimerRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (pending) return;
    const previousPropOrder = previousPropOrderRef.current;
    const propOrderChanged = !sameOrder(previousPropOrder, connectionIds);
    previousPropOrderRef.current = connectionIds;
    if (!propOrderChanged || sameOrder(connectionIds, displayIdsRef.current)) return;
    if (applyInProgress) {
      setDisplayIds(connectionIds);
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      if (appliedTimerRef.current !== null) {
        clearTimeout(appliedTimerRef.current);
        appliedTimerRef.current = null;
      }
      setAutoMovedId(null);
      setFeedback((prev) =>
        prev?.kind === 'auto' || prev?.kind === 'saved' || prev?.kind === 'applied' ? null : prev
      );
      return;
    }
    if (applyNotice && applyNotice.nonce !== lastAppliedNonceRef.current) {
      return;
    }
    setDisplayIds(connectionIds);
    if (!sameIdSet(previousPropOrder, connectionIds)) {
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      setAutoMovedId(null);
      setFeedback((prev) => (prev?.kind === 'auto' ? null : prev));
      return;
    }
    const movedId = connectionIds.at(-1) ?? null;
    if (savedTimerRef.current !== null) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current);
    if (appliedTimerRef.current !== null) {
      clearTimeout(appliedTimerRef.current);
      appliedTimerRef.current = null;
    }
    setFeedback({ kind: 'auto' });
    setAutoMovedId(movedId);
    setAnnouncement(`Precedence order updated automatically for ${displayModel ?? model}.`);
    autoTimerRef.current = setTimeout(() => {
      autoTimerRef.current = null;
      if (!activeRef.current) return;
      setFeedback((prev) => (prev?.kind === 'auto' ? null : prev));
      setAutoMovedId(null);
    }, 2000);
  }, [connectionIds, pending, setDisplayIds, displayModel, model, applyInProgress, applyNotice]);

  useLayoutEffect(() => {
    if (!applyNotice) return;
    if (applyNotice.nonce === lastAppliedNonceRef.current) return;
    lastAppliedNonceRef.current = applyNotice.nonce;
    setDisplayIds(connectionIds);
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    if (savedTimerRef.current !== null) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    if (appliedTimerRef.current !== null) {
      clearTimeout(appliedTimerRef.current);
      appliedTimerRef.current = null;
    }
    setAutoMovedId(null);
    setFeedback({ kind: 'applied', sourceModel: applyNotice.sourceModel });
    appliedTimerRef.current = setTimeout(() => {
      appliedTimerRef.current = null;
      if (!activeRef.current) return;
      setFeedback((prev) => (prev?.kind === 'applied' ? null : prev));
    }, 3000);
  }, [applyNotice, connectionIds, setDisplayIds]);

  const commit = useCallback(
    async (nextIds: string[], focus?: PrecedenceFocus, successAnnouncement?: string) => {
      if (pendingRef.current || applyInProgressRef.current) return;
      if (sameOrder(nextIds, displayIdsRef.current)) return;

      pendingRef.current = true;
      setPending(true);
      attemptedIdsRef.current = nextIds;
      attemptedFocusRef.current = focus ?? null;
      attemptedAnnouncementRef.current = successAnnouncement;
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (appliedTimerRef.current !== null) {
        clearTimeout(appliedTimerRef.current);
        appliedTimerRef.current = null;
      }
      setAutoMovedId(null);
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      setFeedback({ kind: 'saving' });
      setDisplayIds(nextIds);

      let ack: PrecedenceSetAck;
      try {
        ack = await onSetPrecedence({ model, connectionIds: nextIds });
      } catch (error) {
        ack = toSocketFailure(error);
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
    autoMovedId,
    commit,
    retry,
    announcement,
    focusRequest,
    clearFocusRequest,
  };
}

export type PrecedenceOrder = ReturnType<typeof usePrecedenceOrder>;
