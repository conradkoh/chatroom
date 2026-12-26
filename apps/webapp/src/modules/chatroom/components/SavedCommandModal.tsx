'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { X } from 'lucide-react';
import React, { useState, useCallback, useEffect, useRef } from 'react';

import { Z_FLOATING } from './shared/overlayLayers';
import type {
  SavedCommand,
  SavedCommandCreateInput,
  SavedCommandScope,
  SavedCommandType,
  SavedCommandUpdateInput,
} from '../types/savedCommand';
import {
  SAVED_COMMAND_SCOPES,
  SAVED_COMMAND_TYPE_LABELS,
  SAVED_COMMAND_TYPES,
  savedCommandScopeHint,
  savedCommandScopeLabel,
} from '../types/savedCommand';
import { checkDuplicateSavedCommandName } from '../utils/savedCommandValidation';

import { InlineFeedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';
import { exhaustive } from '@/lib/exhaustive';

interface SavedCommandModalProps {
  isOpen: boolean;
  chatroomId: string;
  onClose: () => void;
  onCreated?: () => void;
  /** When provided, the modal is in edit mode and pre-fills from this command. */
  initial?: SavedCommand;
  /** Names already in use grouped by scope (for duplicate prevention) */
  existingNamesByScope: Record<SavedCommandScope, string[]>;
  /** Default scope in create mode (ignored in edit mode). */
  defaultScope?: SavedCommandScope;
  /** True in an ephemeral chatroom. The chatroom scope then names the main chatroom. */
  isEphemeralChatroom?: boolean;
}

/**
 * Pure validation function — checks if a name would create a duplicate within a scope.
 * Re-exported from utils for backward compat in existing tests.
 */
export { checkDuplicateSavedCommandName as checkDuplicateName } from '../utils/savedCommandValidation';

function savedCommandErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('COMMAND_NAME_DUPLICATE'))
    return 'A command with that name already exists in this scope.';
  if (message.includes('COMMAND_PROMPT_EMPTY')) return 'Prompt cannot be empty.';
  if (message.includes('COMMAND_NAME_EMPTY')) return 'Name cannot be empty.';
  return 'Failed to save command. Please try again.';
}

/**
 * Modal dialog for creating or editing a saved command (custom prompt).
 * When `initial` is provided, it operates in edit mode (pre-fills fields, calls updateSavedCommand).
 * Otherwise, it operates in create mode (calls createSavedCommand).
 */
export function SavedCommandModal({
  isOpen,
  chatroomId,
  onClose,
  onCreated,
  initial,
  existingNamesByScope = { user: [], chatroom: [] },
  defaultScope,
  isEphemeralChatroom = false,
}: SavedCommandModalProps) {
  if (!isOpen) return null;
  return (
    <SavedCommandForm
      key={initial?._id ?? 'create'}
      isOpen
      chatroomId={chatroomId}
      onClose={onClose}
      onCreated={onCreated}
      initial={initial}
      existingNamesByScope={existingNamesByScope}
      defaultScope={defaultScope}
      isEphemeralChatroom={isEphemeralChatroom}
    />
  );
}

function SavedCommandForm({
  isOpen,
  chatroomId,
  onClose,
  onCreated,
  initial,
  existingNamesByScope = { user: [], chatroom: [] },
  defaultScope,
  isEphemeralChatroom = false,
}: SavedCommandModalProps) {
  const isEditMode = Boolean(initial);
  const [type, setType] = useState<SavedCommandType>(initial?.type ?? 'prompt');
  const [scope, setScope] = useState<SavedCommandScope>(
    initial?.scope ?? defaultScope ?? 'chatroom'
  );
  const [name, setName] = useState(initial?.name ?? '');
  const [promptText, setPromptText] = useState(initial?.type === 'prompt' ? initial.prompt : '');
  const [nameError, setNameError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { feedback: saveFeedback, error: showSaveError, clear: clearSaveFeedback } = useFeedback();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  const createSavedCommand = useSessionMutation(api.savedCommands.createSavedCommand);
  const updateSavedCommand = useSessionMutation(api.savedCommands.updateSavedCommand);

  // Focus name input when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = setTimeout(() => nameInputRef.current?.focus(), 50);
    return () => clearTimeout(focusTimer);
  }, [isOpen]);

  // Handle Escape key to dismiss
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose]);

  // Focus trap: keep Tab/Shift+Tab within modal when open
  useEffect(() => {
    if (!isOpen || !modalRef.current) return;
    const handleFocusTrap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !modalRef.current) return;
      const focusable = Array.from(
        modalRef.current.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute('disabled'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleFocusTrap);
    return () => document.removeEventListener('keydown', handleFocusTrap);
  }, [isOpen]);

  const handleSubmit = useCallback(async () => {
    const trimmedName = name.trim();
    if (!trimmedName || isSubmitting) return;
    clearSaveFeedback();

    // Duplicate name check (case-insensitive, scope-aware)
    const dupErr = checkDuplicateSavedCommandName(trimmedName, scope, existingNamesByScope, {
      isEditMode,
      initialName: initial?.name,
      initialScope: initial?.scope,
    });
    if (dupErr) {
      setNameError(dupErr);
      return;
    }

    // Build typed payload — validate and assemble per-type
    let createPayload: SavedCommandCreateInput;
    let updatePayload: SavedCommandUpdateInput;
    switch (type) {
      case 'prompt': {
        if (!promptText.trim()) return;
        createPayload = { type: 'prompt', scope, name: trimmedName, prompt: promptText.trim() };
        updatePayload = { type: 'prompt', prompt: promptText.trim() };
        break;
      }
      default:
        exhaustive(type);
    }

    setIsSubmitting(true);
    try {
      if (isEditMode && initial) {
        await updateSavedCommand({
          commandId: initial._id,
          name: trimmedName,
          ...(scope !== initial.scope
            ? {
                scope,
                ...(scope === 'chatroom' ? { chatroomId: chatroomId as Id<'chatroom_rooms'> } : {}),
              }
            : {}),
          command: updatePayload,
        });
      } else {
        await createSavedCommand({
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          command: createPayload,
        });
      }
      onCreated?.();
      onClose();
    } catch (error) {
      console.error('Failed to save command:', error);
      showSaveError(savedCommandErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    name,
    type,
    scope,
    promptText,
    isSubmitting,
    isEditMode,
    initial,
    existingNamesByScope,
    updateSavedCommand,
    createSavedCommand,
    chatroomId,
    onCreated,
    onClose,
    clearSaveFeedback,
    showSaveError,
  ]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit]
  );

  // Determine if the per-type body is valid for submission
  const isTypeBodyValid = (() => {
    switch (type) {
      case 'prompt':
        return promptText.trim().length > 0;
      default:
        return exhaustive(type);
    }
  })();

  const canSubmit = name.trim().length > 0 && isTypeBodyValid && !isSubmitting;

  /** Render the type-specific fields below the Name input */
  const renderTypeBody = () => {
    switch (type) {
      case 'prompt':
        return (
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="command-prompt"
              className="text-xs font-medium text-chatroom-text-secondary uppercase tracking-wider"
            >
              Prompt
            </label>
            <textarea
              id="command-prompt"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter the prompt text to send as a message..."
              rows={5}
              className="w-full px-3 py-2 text-sm bg-chatroom-bg-primary border border-chatroom-border text-chatroom-text-primary placeholder:text-chatroom-text-muted focus:outline-none focus:border-chatroom-border-strong transition-colors resize-none rounded-none"
              disabled={isSubmitting}
            />
            <p className="text-xs text-chatroom-text-muted">Tip: Press ⌘Enter to save quickly.</p>
          </div>
        );
      default:
        return exhaustive(type);
    }
  };

  if (!isOpen) return null;

  return (
    <div className={`fixed inset-0 ${Z_FLOATING} flex items-center justify-center`}>
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="saved-command-modal-title"
        className="relative bg-chatroom-bg-tertiary border-2 border-chatroom-border w-full max-w-md mx-4 flex flex-col max-h-[calc(100dvh-1rem)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-4 py-3 border-b-2 border-chatroom-border">
          <h2
            id="saved-command-modal-title"
            className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary"
          >
            {isEditMode ? 'Edit Command' : 'Create Command'}
          </h2>
          <button
            onClick={onClose}
            className="p-1 text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col bg-chatroom-bg-primary">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
            {/* Type selector */}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="command-type"
                className="text-xs font-medium text-chatroom-text-secondary uppercase tracking-wider"
              >
                Type
              </label>
              <select
                id="command-type"
                value={type}
                onChange={(e) => setType(e.target.value as SavedCommandType)}
                disabled={isEditMode || isSubmitting}
                className="w-full px-3 py-2 text-sm bg-chatroom-bg-primary border border-chatroom-border text-chatroom-text-primary focus:outline-none focus:border-chatroom-border-strong transition-colors rounded-none disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {SAVED_COMMAND_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {SAVED_COMMAND_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>

            {/* Scope selector */}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="command-scope"
                className="text-xs font-medium text-chatroom-text-secondary uppercase tracking-wider"
              >
                Scope
              </label>
              <select
                id="command-scope"
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value as SavedCommandScope);
                  setNameError('');
                }}
                disabled={isSubmitting}
                className="w-full px-3 py-2 text-sm bg-chatroom-bg-primary border border-chatroom-border text-chatroom-text-primary focus:outline-none focus:border-chatroom-border-strong transition-colors rounded-none disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {SAVED_COMMAND_SCOPES.map((s) => (
                  <option key={s} value={s}>
                    {savedCommandScopeLabel(s, isEphemeralChatroom)}
                  </option>
                ))}
              </select>
              <p className="text-xs text-chatroom-text-muted">
                {savedCommandScopeHint(scope, isEphemeralChatroom)}
              </p>
            </div>

            {/* Name field */}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="command-name"
                className="text-xs font-medium text-chatroom-text-secondary uppercase tracking-wider"
              >
                Name
              </label>
              <input
                ref={nameInputRef}
                id="command-name"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError('');
                }}
                onKeyDown={handleKeyDown}
                placeholder="e.g. Summarize thread"
                className="w-full px-3 py-2 text-sm bg-chatroom-bg-primary border border-chatroom-border text-chatroom-text-primary placeholder:text-chatroom-text-muted focus:outline-none focus:border-chatroom-border-strong transition-colors rounded-none"
                disabled={isSubmitting}
              />
              {nameError && <p className="text-xs text-chatroom-status-error">{nameError}</p>}
            </div>

            {/* Type-specific body */}
            {renderTypeBody()}
          </div>
          {saveFeedback ? (
            <div className="shrink-0 px-4 pb-4">
              <InlineFeedback feedback={saveFeedback} />
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center gap-2 px-4 py-3 border-t-2 border-chatroom-border bg-chatroom-bg-tertiary">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="px-4 py-1.5 text-[10px] font-bold uppercase tracking-wide bg-chatroom-accent text-chatroom-bg-primary hover:bg-chatroom-text-secondary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isSubmitting ? 'Saving...' : isEditMode ? 'Save Changes' : 'Save Command'}
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
