'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { useSessionQuery, useSessionMutation } from 'convex-helpers/react/sessions';
import { Paperclip } from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { createFailureMessage, NEW_EPHEMERAL_CHATROOM_DIALOG } from './ephemeralCopy';
import { EphemeralCreateChoices } from './EphemeralCreateChoiceFields';
import {
  createChoiceArgs,
  resolvePresetChoice,
  type EphemeralPresetPick,
  type EphemeralTeamChoice,
} from './ephemeralCreateChoices';
import { useCreateEphemeralChatroom } from './useCreateEphemeralChatroom';
import { AttachedCodeSketchChip } from '../../attachments/codesketch/AttachedCodeSketchChip';
import { useCommandDialogActions } from '../../context/CommandDialogContext';
import {
  getNewEphemeralChatroomOpen,
  setContextManagedDialogCloseBlocked,
  subscribeActiveContextManagedDialog,
} from '../../context/contextManagedDialogsController';
import { useChatInputFileDrop } from '../../hooks/useChatInputFileDrop';
import { formatFileReferenceFinal } from '../../triggers/fileReferenceQuery';
import { WorkspaceUploadProgressList } from '../../workspace/components/WorkspaceUploadProgressList';
import { AttachmentSourcePicker } from '../composer/AttachmentSourcePicker';
import { CodeSketchDialog } from '../composer/codesketch/CodeSketchDialog';
import type { CodeSketchAttachDraft } from '../composer/codesketch/CodeSketchEditor';
import { SketchDialog } from '../composer/SketchDialog';
import { measureTextareaContentHeightPx } from '../messageInputAutosize';
import { ComposerAccessoryButton } from '../shared/ComposerAccessoryButton';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
} from '@/components/ui/fixed-modal';
import { useFeedback } from '@/hooks/useFeedback';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { useVisualViewportKeyboardInset } from '@/hooks/useMobileKeyboard';

/** The textarea grows from 2 rows to this height, then scrolls inside itself. */
const TEXTAREA_MAX_HEIGHT_PX = 160;
/** Matches the Tailwind `sm` breakpoint, where FixedModal stops being full-screen. */
const DESKTOP_BREAKPOINT_PX = 640;

export interface NewEphemeralChatroomDialogProps {
  /**
   * The open chatroom. An owned main chatroom becomes the child's parent; an
   * owned ephemeral chatroom resolves to its main parent in the backend query
   * and create call.
   */
  parentChatroomId: Id<'chatroom_rooms'>;
  /**
   * Called after Cancel, Escape, backdrop click, and the header X. A successful
   * create opens the new child chatroom instead.
   */
  onAfterClose: () => void;
}

// fallow-ignore-next-line complexity
export function NewEphemeralChatroomDialog({
  parentChatroomId,
  onAfterClose,
}: NewEphemeralChatroomDialogProps) {
  const open = useSyncExternalStore(
    subscribeActiveContextManagedDialog,
    getNewEphemeralChatroomOpen,
    () => false
  );
  const { closeDialog } = useCommandDialogActions();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const isDesktop = useIsDesktop(DESKTOP_BREAKPOINT_PX);
  const keyboardInsetPx = useVisualViewportKeyboardInset(open && !isDesktop);
  // The upload target is the workspace the setup will copy.
  const eligibility = useSessionQuery(
    api.chatrooms.getEphemeralEligibility,
    open ? { parentChatroomId } : 'skip'
  );

  // A closed dialog is never busy.
  useEffect(() => {
    if (!open) setBusy(false);
  }, [open]);

  // While a create is in flight, no command surface may close or replace the dialog.
  useEffect(() => {
    setContextManagedDialogCloseBlocked(busy);
    return () => setContextManagedDialogCloseBlocked(false);
  }, [busy]);

  const handleCancel = useCallback(() => {
    if (busy) return;
    closeDialog();
    onAfterClose();
  }, [busy, closeDialog, onAfterClose]);

  const handleCreated = useCallback(
    (chatroomId: Id<'chatroom_rooms'>) => {
      // The close block guards every command surface, including this close.
      setContextManagedDialogCloseBlocked(false);
      closeDialog();
      router.push(`/app/chatroom?id=${chatroomId}`);
    },
    [closeDialog, router]
  );

  return (
    <FixedModal isOpen={open} onClose={handleCancel} maxWidth="max-w-xl" className="sm:h-[26rem]">
      {open ? (
        <NewEphemeralChatroomForm
          parentChatroomId={parentChatroomId}
          eligibility={eligibility}
          busy={busy}
          setBusy={setBusy}
          keyboardInsetPx={keyboardInsetPx}
          onCancel={handleCancel}
          onCreated={handleCreated}
        />
      ) : null}
    </FixedModal>
  );
}

interface NewEphemeralChatroomFormProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The shared eligibility read. `undefined` while it loads. */
  eligibility: EphemeralEligibility | undefined;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  keyboardInsetPx: number;
  onCancel: () => void;
  /** Called after a successful create. The dialog closes and opens the new child chatroom. */
  onCreated: (chatroomId: Id<'chatroom_rooms'>) => void;
}

// fallow-ignore-next-line complexity
function NewEphemeralChatroomForm({
  parentChatroomId,
  eligibility,
  busy,
  setBusy,
  keyboardInsetPx,
  onCancel,
  onCreated,
}: NewEphemeralChatroomFormProps) {
  const [text, setText] = useState('');
  const [sketchOpen, setSketchOpen] = useState(false);
  const [codeSketchOpen, setCodeSketchOpen] = useState(false);
  const [attachedSketches, setAttachedSketches] = useState<CodeSketchAttachDraft[]>([]);
  const [teamChoice, setTeamChoice] = useState<EphemeralTeamChoice>('inherit');
  const [presetPick, setPresetPick] = useState<EphemeralPresetPick | null>(null);
  const { feedback, error: showError, clear: clearFeedback } = useFeedback();
  const machineId = eligibility?.sourceMachineId ?? null;
  const workingDir = eligibility?.sourceWorkingDir ?? null;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const createEphemeralChatroom = useSessionMutation(api.chatrooms.createEphemeralChatroom);
  const createChild = useCreateEphemeralChatroom({
    parentChatroomId,
    create: createEphemeralChatroom,
  });
  // The form mounts only while open, so the read drops when the dialog closes.
  const presetOptions = useSessionQuery(api.agentModelPresets.listEphemeralCreatePresetOptions, {
    parentChatroomId,
    ...(teamChoice === 'inherit' ? {} : { teamPresetId: teamChoice }),
  });
  const preset = resolvePresetChoice(teamChoice, presetPick, presetOptions);
  const choiceArgs = createChoiceArgs(teamChoice, preset);

  const {
    uploadJobs,
    isDragging,
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    fileInputRef,
    handleAttachClick,
    handleFileInputChange,
    handlePaste,
    attachFiles,
    attachError,
    dismissAttachError,
    dismissUploadJob,
  } = useChatInputFileDrop({
    machineId,
    workingDir,
    message: text,
    setMessage: setText,
    textareaRef,
  });

  // Focus the message input at once, after the modal's own focus manager runs.
  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = `${measureTextareaContentHeightPx(textarea, TEXTAREA_MAX_HEIGHT_PX)}px`;
  }, [text]);

  const hasBlockingUploads = uploadJobs.some((job) => job.phase !== 'complete');
  const canSubmit = !busy && !hasBlockingUploads && choiceArgs !== null;

  const handleChange = useCallback(
    (value: string) => {
      setText(value);
      clearFeedback();
    },
    [clearFeedback]
  );

  const handleTeamChange = useCallback(
    (team: EphemeralTeamChoice) => {
      setTeamChoice(team);
      // The next pick belongs to the new team choice; the default comes from the new options result.
      setPresetPick(null);
      clearFeedback();
    },
    [clearFeedback]
  );

  const handlePresetPick = useCallback(
    (pick: EphemeralPresetPick) => {
      setPresetPick(pick);
      clearFeedback();
    },
    [clearFeedback]
  );

  // fallow-ignore-next-line complexity
  const handleSubmit = useCallback(async () => {
    if (!canSubmit || choiceArgs === null) return;
    clearFeedback();
    setBusy(true);
    const trimmed = text.trim();
    // Every create opens the new child at once; the first message arrives when setup is ready.
    const outcome = await createChild({
      ...(trimmed === '' ? {} : { firstMessage: trimmed }),
      ...(attachedSketches.length === 0
        ? {}
        : { attachedCodeSketchDraftIds: attachedSketches.map((s) => s.id) }),
      ...choiceArgs,
    });
    if (outcome.status === 'created') {
      onCreated(outcome.chatroomId);
      return;
    }
    // `dropped` means another submit is still pending, so keep every control locked.
    if (outcome.status === 'failed') {
      setBusy(false);
      showError(createFailureMessage(outcome.error));
    }
  }, [
    attachedSketches,
    canSubmit,
    choiceArgs,
    clearFeedback,
    createChild,
    onCreated,
    setBusy,
    showError,
    text,
  ]);

  /** Dismissing a failed job also removes its reference text, so the message keeps no dead path. */
  const handleDismissUpload = useCallback(
    (id: string) => {
      const job = uploadJobs.find((candidate) => candidate.id === id);
      if (job?.phase === 'error') {
        const reference = formatFileReferenceFinal(job.filePath);
        setText((current) =>
          current
            .replace(reference, '')
            .replace(/[ \t]{2,}/g, ' ')
            .trim()
        );
      }
      dismissUploadJob(id);
    },
    [dismissUploadJob, uploadJobs]
  );

  const attachFeedback = useMemo(
    () => (attachError ? { id: 1, tone: 'error' as const, message: attachError } : null),
    [attachError]
  );

  return (
    <FixedModalContent
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      style={keyboardInsetPx > 0 ? { paddingBottom: keyboardInsetPx } : undefined}
      className={isDragging ? 'ring-2 ring-inset ring-chatroom-accent/60' : undefined}
    >
      <FixedModalHeader onClose={onCancel} closeDisabled={busy}>
        <FixedModalTitle>{NEW_EPHEMERAL_CHATROOM_DIALOG.title}</FixedModalTitle>
      </FixedModalHeader>

      <FixedModalBody className="flex flex-col gap-2 px-4 py-4">
        <div className="shrink-0 rounded-none border-2 border-chatroom-border bg-chatroom-bg-primary overflow-hidden">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => handleChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
              event.preventDefault();
              void handleSubmit();
            }}
            onPaste={handlePaste}
            placeholder={NEW_EPHEMERAL_CHATROOM_DIALOG.placeholder}
            aria-label={NEW_EPHEMERAL_CHATROOM_DIALOG.inputLabel}
            disabled={busy}
            rows={2}
            className="block w-full self-start bg-transparent border-none outline-none text-sm text-chatroom-text-primary placeholder:text-chatroom-text-muted px-2 py-1.5 resize-none overflow-y-auto"
          />
        </div>

        <div className="-mx-3">
          <WorkspaceUploadProgressList jobs={uploadJobs} embedded onDismiss={handleDismissUpload} />
        </div>

        {attachedSketches.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {attachedSketches.map((s) => (
              <AttachedCodeSketchChip
                key={s.id}
                mode="editable"
                draftId={s.id}
                name={s.name}
                fileCount={s.fileCount}
                contentChars={s.contentChars}
                onRemove={() => setAttachedSketches((prev) => prev.filter((x) => x.id !== s.id))}
              />
            ))}
          </div>
        ) : null}

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleFileInputChange}
            aria-hidden
            tabIndex={-1}
          />
          <AttachmentSourcePicker
            disabled={busy}
            onPickFile={handleAttachClick}
            onPickSketch={() => setSketchOpen(true)}
            onPickCodeSketch={() => setCodeSketchOpen(true)}
            trigger={
              <ComposerAccessoryButton
                aria-label={NEW_EPHEMERAL_CHATROOM_DIALOG.attachAriaLabel}
                disabled={busy}
                className="disabled:opacity-50 disabled:cursor-not-allowed"
                icon={<Paperclip size={14} aria-hidden />}
              >
                {NEW_EPHEMERAL_CHATROOM_DIALOG.attachLabel}
              </ComposerAccessoryButton>
            }
          />
          <SketchDialog
            open={sketchOpen}
            onOpenChange={setSketchOpen}
            onSave={(file) => attachFiles([file])}
          />
          <CodeSketchDialog
            open={codeSketchOpen}
            onOpenChange={setCodeSketchOpen}
            onAttach={(d) => {
              if (attachedSketches.some((s) => s.id === d.id)) return false;
              setAttachedSketches((prev) => [...prev, d]);
              return true;
            }}
          />
        </div>

        <InlineFeedback
          feedback={attachFeedback}
          onDismiss={dismissAttachError}
          data-testid="new-ephemeral-attach-feedback"
          className="shrink-0"
        />

        <p className="text-[10px] leading-snug text-chatroom-text-muted">
          {NEW_EPHEMERAL_CHATROOM_DIALOG.emptyNote}
        </p>

        <EphemeralCreateChoices
          ready={eligibility !== undefined}
          options={presetOptions}
          teamChoice={teamChoice}
          preset={preset}
          disabled={busy}
          onTeamChange={handleTeamChange}
          onPresetPick={handlePresetPick}
        />
      </FixedModalBody>

      <InlineFeedback
        feedback={feedback}
        onDismiss={clearFeedback}
        data-testid="new-ephemeral-create-feedback"
        className="mx-4 mb-3 shrink-0"
      />

      <div className="flex items-center gap-2 px-4 py-3 border-t-2 border-chatroom-border bg-chatroom-bg-tertiary flex-shrink-0">
        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={!canSubmit}
          data-testid="new-ephemeral-submit"
          className="inline-flex h-8 shrink-0 items-center whitespace-nowrap px-4 text-[10px] font-bold uppercase tracking-wide bg-chatroom-accent text-chatroom-bg-primary hover:bg-chatroom-text-secondary focus-visible:bg-chatroom-text-secondary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {busy ? NEW_EPHEMERAL_CHATROOM_DIALOG.submitting : NEW_EPHEMERAL_CHATROOM_DIALOG.submit}
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="inline-flex h-8 shrink-0 items-center whitespace-nowrap px-3 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-muted hover:text-chatroom-text-primary hover:bg-chatroom-bg-hover focus-visible:bg-chatroom-bg-hover focus-visible:text-chatroom-text-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {NEW_EPHEMERAL_CHATROOM_DIALOG.cancel}
        </button>
      </div>
    </FixedModalContent>
  );
}
