'use client';

import { History } from 'lucide-react';
import React, { useState, useCallback, useEffect, useRef, type RefObject } from 'react';

import { BacklogDraftDiscardDialog } from './BacklogDraftDiscardDialog';
import { detailModalRichTextEditorProseClassNames } from './detail-modal';
import { RichTextEditor } from './detail-modal-shared';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
} from '@/components/ui/fixed-modal';
import { useFeedback } from '@/hooks/useFeedback';
import {
  clearBacklogDraft,
  readBacklogDraft,
  saveBacklogDraft,
} from '@/modules/chatroom/utils/backlogDraftStorage';

const DRAFT_SAVE_DEBOUNCE_MS = 500;
const SUBMIT_FAILURE_MESSAGE = "Couldn't add backlog item. Your text is kept.";

export interface BacklogCreateModalProps {
  isOpen: boolean;
  chatroomId: string;
  /** Keeps the saved draft: Cancel, the header close control, Escape, and the backdrop all call this. */
  onClose: () => void;
  onSubmit: (content: string) => Promise<void>;
}

/** Header row: title, restored-draft indicator (restored draft only), and the close control. */
function BacklogCreateHeader({
  isRestoredDraft,
  hasContent,
  onClose,
}: {
  isRestoredDraft: boolean;
  hasContent: boolean;
  onClose: () => void;
}) {
  const showDraftRestored = isRestoredDraft && hasContent;

  return (
    <FixedModalHeader onClose={onClose}>
      <FixedModalTitle>Add Backlog Item</FixedModalTitle>
      {showDraftRestored && (
        <p
          role="status"
          data-testid="backlog-draft-restored"
          className="ml-auto mr-2 flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[10px] font-bold uppercase tracking-wide text-chatroom-status-info"
        >
          <History size={12} aria-hidden />
          Draft restored
        </p>
      )}
    </FixedModalHeader>
  );
}

/** Markdown editor body: restored text focuses with the caret at the end. */
function BacklogCreateEditor({
  content,
  isRestoredDraft,
  onChange,
  onCmdEnter,
}: {
  content: string;
  isRestoredDraft: boolean;
  onChange: (value: string) => void;
  onCmdEnter: () => void;
}) {
  return (
    <FixedModalBody className="flex flex-col p-0 overflow-hidden">
      <RichTextEditor
        value={content}
        onChange={onChange}
        placeholder="Write your task description in markdown..."
        autoFocus={isRestoredDraft ? 'end' : true}
        onCmdEnter={onCmdEnter}
        className="flex-1 flex flex-col min-h-0"
        proseClassName={detailModalRichTextEditorProseClassNames}
      />
    </FixedModalBody>
  );
}

/** Footer row: submit, spacer, Discard draft (non-empty content only), Cancel. */
function BacklogCreateFooter({
  hasContent,
  isSubmitting,
  discardButtonRef,
  onAdd,
  onDiscard,
  onCancel,
}: {
  hasContent: boolean;
  isSubmitting: boolean;
  discardButtonRef: RefObject<HTMLButtonElement | null>;
  onAdd: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-4 py-3 border-t-2 border-chatroom-border bg-chatroom-bg-tertiary flex-shrink-0">
      <button
        type="button"
        onClick={onAdd}
        disabled={!hasContent || isSubmitting}
        className="inline-flex h-8 shrink-0 items-center whitespace-nowrap px-4 text-[10px] font-bold uppercase tracking-wide bg-chatroom-accent text-chatroom-bg-primary hover:bg-chatroom-text-secondary focus-visible:bg-chatroom-text-secondary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {isSubmitting ? 'Adding...' : 'Add to Backlog'}
      </button>
      <div className="flex-1" />
      {hasContent && (
        <button
          type="button"
          ref={discardButtonRef}
          onClick={onDiscard}
          disabled={isSubmitting}
          data-testid="backlog-draft-discard"
          className="inline-flex h-8 shrink-0 items-center whitespace-nowrap px-3 text-[10px] font-bold uppercase tracking-wide text-chatroom-status-error hover:bg-chatroom-status-error/10 focus-visible:bg-chatroom-status-error/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Discard draft
        </button>
      )}
      <button
        type="button"
        onClick={onCancel}
        className="inline-flex h-8 shrink-0 items-center whitespace-nowrap px-3 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover focus-visible:bg-chatroom-bg-hover focus-visible:text-chatroom-text-primary transition-colors"
      >
        Cancel
      </button>
    </div>
  );
}

export function BacklogCreateModal({
  isOpen,
  chatroomId,
  onClose,
  onSubmit,
}: BacklogCreateModalProps) {
  const [content, setContent] = useState('');
  const [isRestoredDraft, setIsRestoredDraft] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  const { feedback, error: showError, clear: clearFeedback } = useFeedback();
  const discardButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  // Snapshot the saved draft in the render phase so the modal mounts with it and
  // a closed dialog holds no state from the previous open.
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      const draft = readBacklogDraft(chatroomId);
      setContent(draft ?? '');
      setIsRestoredDraft(draft !== null);
      setIsSubmitting(false);
      setConfirmOpen(false);
      clearFeedback();
    }
  }

  // Save 500 ms after the last keystroke while the dialog is open.
  useEffect(() => {
    if (!isOpen) return;

    const timer = setTimeout(() => {
      if (content.trim()) saveBacklogDraft(chatroomId, content);
      else clearBacklogDraft(chatroomId);
    }, DRAFT_SAVE_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [isOpen, chatroomId, content]);

  // Flush the latest text when the dialog closes, even before the debounce fires.
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;

    if (content.trim()) saveBacklogDraft(chatroomId, content);
    else clearBacklogDraft(chatroomId);
  }, [isOpen, chatroomId, content]);

  const handleChange = useCallback(
    (value: string) => {
      setContent(value);
      if (!value.trim()) setIsRestoredDraft(false);
      clearFeedback();
    },
    [clearFeedback]
  );

  const handleSubmit = useCallback(async () => {
    if (!content.trim() || isSubmitting) return;

    clearFeedback();
    setIsSubmitting(true);
    try {
      await onSubmit(content.trim());
      clearBacklogDraft(chatroomId);
      setContent('');
      setIsRestoredDraft(false);
      onClose();
    } catch (error) {
      console.error('Failed to create task:', error);
      showError(SUBMIT_FAILURE_MESSAGE);
    } finally {
      setIsSubmitting(false);
    }
  }, [content, isSubmitting, onSubmit, onClose, chatroomId, clearFeedback, showError]);

  const handleDiscardRequest = useCallback(() => {
    // Focus the trigger explicitly so the confirmation returns focus to it on dismiss.
    discardButtonRef.current?.focus();
    setConfirmOpen(true);
  }, []);

  const handleDiscardConfirm = useCallback(() => {
    clearBacklogDraft(chatroomId);
    setContent('');
    setIsRestoredDraft(false);
    setConfirmOpen(false);
    onClose();
  }, [chatroomId, onClose]);

  const hasContent = content.trim().length > 0;

  return (
    <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-2xl" className="sm:max-h-[80vh]">
      <FixedModalContent>
        <BacklogCreateHeader
          isRestoredDraft={isRestoredDraft}
          hasContent={hasContent}
          onClose={onClose}
        />

        <InlineFeedback
          feedback={feedback}
          onDismiss={clearFeedback}
          data-testid="backlog-submit-feedback"
          className="mx-4 mt-3 shrink-0"
        />

        <BacklogCreateEditor
          content={content}
          isRestoredDraft={isRestoredDraft}
          onChange={handleChange}
          onCmdEnter={handleSubmit}
        />

        <BacklogCreateFooter
          hasContent={hasContent}
          isSubmitting={isSubmitting}
          discardButtonRef={discardButtonRef}
          onAdd={handleSubmit}
          onDiscard={handleDiscardRequest}
          onCancel={onClose}
        />

        <BacklogDraftDiscardDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onConfirm={handleDiscardConfirm}
          finalFocusRef={discardButtonRef}
        />
      </FixedModalContent>
    </FixedModal>
  );
}
