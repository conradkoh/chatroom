'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { CHATROOM_RENAME_FEEDBACK } from './chatroomMenuCopy';

import { describeError } from '@/lib/errors';

export interface InlineChatroomRename {
  isEditing: boolean;
  editedName: string;
  setEditedName: (value: string) => void;
  isPending: boolean;
  editorRef: RefObject<HTMLDivElement | null>;
  startEdit: (initialName: string) => void;
  cancel: () => void;
  save: () => Promise<void>;
}

type RenameSavePlan = { kind: 'cancel' } | { kind: 'overlong' } | { kind: 'send'; name: string };

function planRenameSave(editedName: string, initialName: string): RenameSavePlan {
  const trimmed = editedName.trim();
  if (trimmed === '' || trimmed === initialName.trim()) return { kind: 'cancel' };
  if (trimmed.length > 100) return { kind: 'overlong' };
  return { kind: 'send', name: trimmed };
}

function isPointerInsideEditor(editor: HTMLDivElement | null, target: EventTarget | null): boolean {
  return editor !== null && target instanceof Node && editor.contains(target);
}

function shouldReturnFocus(editor: HTMLDivElement | null): boolean {
  const active = document.activeElement;
  return active === document.body || (active !== null && editor?.contains(active) === true);
}

export function useInlineChatroomRename(args: {
  chatroomId: Id<'chatroom_rooms'>;
  returnFocusRef: RefObject<HTMLElement | null>;
  onError: (message: string) => void;
  onClearError: () => void;
}): InlineChatroomRename {
  const { chatroomId, returnFocusRef, onError, onClearError } = args;
  const renameChatroom = useSessionMutation(api.chatrooms.rename);
  const [isEditing, setIsEditing] = useState(false);
  const [editedName, setEditedName] = useState('');
  const [isPending, setIsPending] = useState(false);
  const initialNameRef = useRef('');
  const editorRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);

  const returnFocus = useCallback(() => {
    if (shouldReturnFocus(editorRef.current)) returnFocusRef.current?.focus();
  }, [returnFocusRef]);

  const finishEditing = useCallback(
    (withFocusReturn: boolean) => {
      onClearError();
      setIsEditing(false);
      setEditedName('');
      if (withFocusReturn) returnFocus();
    },
    [onClearError, returnFocus]
  );

  const startEdit = useCallback(
    (initialName: string) => {
      onClearError();
      initialNameRef.current = initialName;
      setEditedName(initialName);
      setIsEditing(true);
    },
    [onClearError]
  );

  const cancel = useCallback(() => {
    finishEditing(true);
  }, [finishEditing]);

  const sendRename = useCallback(
    async (name: string) => {
      onClearError();
      pendingRef.current = true;
      setIsPending(true);
      try {
        await renameChatroom({ chatroomId, name });
        finishEditing(true);
      } catch (error) {
        onError(describeError(error, { fallback: CHATROOM_RENAME_FEEDBACK.failed }).message);
      } finally {
        pendingRef.current = false;
        setIsPending(false);
      }
    },
    [chatroomId, finishEditing, onClearError, onError, renameChatroom]
  );

  const save = useCallback(async () => {
    if (pendingRef.current) return;
    const plan = planRenameSave(editedName, initialNameRef.current);
    if (plan.kind === 'cancel') {
      finishEditing(true);
      return;
    }
    if (plan.kind === 'overlong') {
      onError(CHATROOM_RENAME_FEEDBACK.failed);
      return;
    }
    await sendRename(plan.name);
  }, [editedName, finishEditing, onError, sendRename]);

  useEffect(() => {
    if (!isEditing) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (pendingRef.current) return;
      if (isPointerInsideEditor(editorRef.current, event.target)) return;
      finishEditing(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [finishEditing, isEditing]);

  return {
    isEditing,
    editedName,
    setEditedName,
    isPending,
    editorRef,
    startEdit,
    cancel,
    save,
  };
}
