'use client';

import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';

import {
  inlineEditableTitleDisplayClassName,
  inlineEditableTitleInputClassName,
} from './inline-editable-title-styles';
import { InlineEditableTitleDisplay } from './InlineEditableTitleDisplay';
import { InlineEditableTitleEditing } from './InlineEditableTitleEditing';

export type InlineEditableTitleInputSelection = 'select-all' | 'caret-end';

export interface InlineEditableTitleProps {
  value: string;
  editedValue: string;
  onEditedValueChange: (value: string) => void;
  isEditing: boolean;
  onStartEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
  isPending?: boolean;
  /** Opt-in save disable while editing (e.g. realtime validation). Default false. */
  isSaveDisabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  maxLength?: number;
  placeholder?: string;
  editButtonTitle: string;
  saveButtonTitle?: string;
  cancelButtonTitle?: string;
  inputAriaLabel: string;
  displayClassName?: string;
  inputClassName?: string;
  containerClassName?: string;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Render the whole display as one button. Default false keeps the passive span + pencil button. */
  clickableDisplay?: boolean;
  /** Text selection on edit entry. Default 'select-all' preserves current behaviour. */
  inputSelection?: InlineEditableTitleInputSelection;
}

export function InlineEditableTitle({
  value,
  editedValue,
  onEditedValueChange,
  isEditing,
  onStartEdit,
  onCancel,
  onSave,
  isPending = false,
  isSaveDisabled = false,
  inputRef,
  maxLength,
  placeholder,
  editButtonTitle,
  saveButtonTitle = 'Save',
  cancelButtonTitle = 'Cancel',
  inputAriaLabel,
  displayClassName = inlineEditableTitleDisplayClassName,
  inputClassName = inlineEditableTitleInputClassName,
  containerClassName,
  onPaste,
  onKeyDown,
  clickableDisplay = false,
  inputSelection = 'select-all',
}: InlineEditableTitleProps) {
  const displayButtonRef = useRef<HTMLButtonElement>(null);
  const wasEditingRef = useRef(isEditing);
  useEffect(() => {
    const wasEditing = wasEditingRef.current;
    wasEditingRef.current = isEditing;
    if (wasEditing && !isEditing) displayButtonRef.current?.focus();
  }, [isEditing]);

  if (isEditing) {
    return (
      <InlineEditableTitleEditing
        editedValue={editedValue}
        onEditedValueChange={onEditedValueChange}
        onCancel={onCancel}
        onSave={onSave}
        isPending={isPending}
        isSaveDisabled={isSaveDisabled}
        inputRef={inputRef}
        maxLength={maxLength}
        placeholder={placeholder}
        saveButtonTitle={saveButtonTitle}
        cancelButtonTitle={cancelButtonTitle}
        inputAriaLabel={inputAriaLabel}
        inputClassName={inputClassName}
        containerClassName={containerClassName}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        inputSelection={inputSelection}
      />
    );
  }

  return (
    <InlineEditableTitleDisplay
      value={value}
      displayClassName={displayClassName}
      containerClassName={containerClassName}
      editButtonTitle={editButtonTitle}
      onStartEdit={onStartEdit}
      clickableDisplay={clickableDisplay}
      buttonRef={displayButtonRef}
    />
  );
}
