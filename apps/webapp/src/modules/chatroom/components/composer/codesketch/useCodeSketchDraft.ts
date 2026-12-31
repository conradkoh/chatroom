'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { CodeSketchEntry } from '@workspace/shared/domain/codesketch';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useRef, useState } from 'react';

import { describeError } from '@/lib/errors';

export type CodeSketchSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export type CodeSketchDraftData = {
  _id: Id<'chatroom_codesketchDrafts'>;
  name: string;
  entries: CodeSketchEntry[];
  updatedAt: number;
};

// fallow-ignore-next-line complexity
export function useCodeSketchDraft(draftId: Id<'chatroom_codesketchDrafts'> | null): {
  status: 'loading' | 'ready' | 'error';
  loadError: string | null;
  draft: CodeSketchDraftData | null;
  saveState: CodeSketchSaveState;
  saveError: string | null;
  setName: (name: string) => void;
  setEntries: (entries: CodeSketchEntry[]) => void;
  retrySave: () => void;
  retryLoad: () => void;
  flush: () => Promise<boolean>;
} {
  const writeDraft = useSessionMutation(api.codesketches.writeDraft);

  let serverDraft: CodeSketchDraftData | undefined;
  let queryError: unknown = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    serverDraft = useSessionQuery(api.codesketches.getDraft, draftId ? { draftId } : 'skip');
  } catch (error) {
    queryError = error;
  }

  const [local, setLocal] = useState<CodeSketchDraftData | null>(null);
  const [saveState, setSaveState] = useState<CodeSketchSaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const loadedIdRef = useRef<Id<'chatroom_codesketchDrafts'> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localRef = useRef<CodeSketchDraftData | null>(null);
  localRef.current = local;
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const dirtyRef = useRef(false);

  // Capture first result for an id; ignore later emissions for same id.
  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (!draftId) {
      loadedIdRef.current = null;
      setLocal(null);
      return;
    }
    if (loadedIdRef.current === draftId) return;
    if (serverDraft && serverDraft._id === draftId) {
      loadedIdRef.current = draftId;
      setLocal(serverDraft);
      localRef.current = serverDraft;
      setSaveState('saved');
      dirtyRef.current = false;
    }
  }, [draftId, serverDraft]);

  // fallow-ignore-next-line complexity
  const doSave = useCallback(async (): Promise<boolean> => {
    const current = localRef.current;
    if (!draftId || !current) return false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setSaveState('saving');
    try {
      const result = await writeDraft({
        draftId,
        name: current.name,
        entries: current.entries,
      });
      dirtyRef.current = false;
      setSaveState('saved');
      setSaveError(null);
      setLocal((prev) => (prev ? { ...prev, updatedAt: result.updatedAt } : prev));
      return true;
    } catch (error) {
      setSaveState('error');
      setSaveError(describeError(error, { fallback: 'Could not save.' }).message);
      return false;
    }
  }, [draftId, writeDraft]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState('pending');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void doSave();
    }, 800);
  }, [doSave]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [draftId]);

  // Update localRef synchronously so a flush in the same tick saves the new
  // value, not the value from the last render.
  const setName = useCallback(
    (name: string) => {
      if (localRef.current) localRef.current = { ...localRef.current, name };
      setLocal((prev) => (prev ? { ...prev, name } : prev));
      scheduleSave();
    },
    [scheduleSave]
  );

  const setEntries = useCallback(
    (entries: CodeSketchEntry[]) => {
      if (localRef.current) localRef.current = { ...localRef.current, entries };
      setLocal((prev) => (prev ? { ...prev, entries } : prev));
      scheduleSave();
    },
    [scheduleSave]
  );

  const retrySave = useCallback(() => {
    void doSave();
  }, [doSave]);

  const retryLoad = useCallback(() => {
    loadedIdRef.current = null;
    setRetryNonce((n) => n + 1);
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (!localRef.current) return false;
    // A failed save leaves the draft dirty, so flush retries it.
    return dirtyRef.current ? doSave() : true;
  }, [doSave]);

  // retryNonce is intentionally part of status derivation to force re-render on retry.
  void retryNonce;

  const status: 'loading' | 'ready' | 'error' = queryError ? 'error' : local ? 'ready' : 'loading';

  return {
    status,
    loadError: queryError
      ? describeError(queryError, { fallback: 'Could not load this draft.' }).message
      : null,
    draft: local,
    saveState,
    saveError,
    setName,
    setEntries,
    retrySave,
    retryLoad,
    flush,
  };
}
