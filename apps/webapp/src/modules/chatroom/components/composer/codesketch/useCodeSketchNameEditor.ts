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
 * through setName and flushes it. An invalid name keeps editing open with
 * an inline error instead of committing or closing silently.
 */
export function useCodeSketchNameEditor({ name, setName, flush }: UseCodeSketchNameEditorParams) {
  const [isEditing, setIsEditing] = useState(false);
  const [editedName, setEditedNameState] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  const setEditedName = useCallback((value: string) => {
    setEditedNameState(value);
    setNameError(null);
  }, []);

  const handleStartEdit = useCallback(() => {
    setEditedNameState(name);
    setNameError(null);
    setIsEditing(true);
  }, [name]);

  const handleCancel = useCallback(() => {
    setIsEditing(false);
    setEditedNameState('');
    setNameError(null);
  }, []);

  const handleSave = useCallback(async () => {
    const trimmed = editedName.trim();
    const validation = validateCodeSketchName(trimmed);
    if (!validation.ok) {
      setNameError(nameErrorMessage(validation.reason));
      return;
    }
    setNameError(null);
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
        setNameError('Could not save the new name. Try again.');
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
    handleStartEdit,
    handleCancel,
    handleSave,
  };
}
