'use client';

import {
  CODESKETCH_MAX_NAME_LENGTH,
  validateCodeSketchName,
  type CodeSketchInvalidReason,
} from '@workspace/shared/domain/codesketch';
import { useCallback, useState } from 'react';

export interface UseCodeSketchNameEditorParams {
  name: string;
  setName: (name: string) => void;
  flush: () => Promise<boolean>;
}

function nameErrorMessage(reason: CodeSketchInvalidReason): string {
  switch (reason) {
    case 'empty_name':
      return 'Enter a codesketch name.';
    case 'name_too_long':
      return `Use ${CODESKETCH_MAX_NAME_LENGTH} characters or fewer.`;
    default:
      return 'That name has characters a codesketch name cannot use.';
  }
}

/**
 * Mirrors useChatroomTitleEditor for the codesketch draft model.
 * The edited value stays local until save. Save commits the trimmed value
 * through setName and flushes it. While editing, the validation error is
 * derived from the trimmed edited value on every render, so it appears on
 * the keystroke that turns the value invalid and clears on the keystroke
 * that returns it to valid. An invalid name keeps editing open; the save
 * handler re-validates as a guard so Enter commits nothing while invalid.
 * A failed flush is separate state: typing clears it, and only an explicit
 * save retries the write.
 */
export function useCodeSketchNameEditor({ name, setName, flush }: UseCodeSketchNameEditorParams) {
  const [isEditing, setIsEditing] = useState(false);
  const [editedName, setEditedNameState] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [flushError, setFlushError] = useState<string | null>(null);

  const validation = validateCodeSketchName(editedName);
  const validationError = isEditing && !validation.ok ? nameErrorMessage(validation.reason) : null;
  const isEditedNameInvalid = validationError !== null;
  const nameError = validationError ?? flushError;

  const setEditedName = useCallback((value: string) => {
    setEditedNameState(value);
    setFlushError(null);
  }, []);

  const handleStartEdit = useCallback(() => {
    setEditedNameState(name);
    setFlushError(null);
    setIsEditing(true);
  }, [name]);

  const handleCancel = useCallback(() => {
    setIsEditing(false);
    setEditedNameState('');
    setFlushError(null);
  }, []);

  const handleSave = useCallback(async () => {
    const trimmed = editedName.trim();
    const saveValidation = validateCodeSketchName(trimmed);
    if (!saveValidation.ok) {
      return;
    }
    setFlushError(null);
    if (trimmed === name) {
      setIsEditing(false);
      return;
    }
    setIsPending(true);
    try {
      setName(trimmed);
      const flushed = await flush();
      if (flushed) {
        setIsEditing(false);
      } else {
        setFlushError('Could not save the new name. Try again.');
      }
    } finally {
      setIsPending(false);
    }
  }, [editedName, flush, name, setName]);

  return {
    isEditing,
    editedName,
    setEditedName,
    isPending,
    nameError,
    isEditedNameInvalid,
    handleStartEdit,
    handleCancel,
    handleSave,
  };
}
