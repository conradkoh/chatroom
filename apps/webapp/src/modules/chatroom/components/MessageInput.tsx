'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { AlertTriangle, ArrowUp, Loader2, Paperclip, X } from 'lucide-react';
import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';

import {
  AttachedBacklogItemChip,
  AttachedMessageChip,
  AttachedSnippetChip,
  AttachedTaskChip,
  buildExplorerSelectionPrefill,
  renderInlineReference,
  subscribeComposerPrefill,
  subscribeComposerTextPrefill,
  useAttachments,
  useBacklogAttachments,
  useMessageAttachments,
  useSnippetAttachments,
  useTaskAttachments,
} from '../attachments';
import { AttachmentSourcePicker } from './composer/AttachmentSourcePicker';
import { SketchDialog } from './composer/SketchDialog';
import { FileReferenceAutocomplete } from './FileReferenceAutocomplete';
import type { FileEntry } from './FileSelector/useFileSelector';
import {
  getEffectiveMaxTextareaHeightPx,
  getViewportHeightPx,
  MAX_TEXTAREA_HEIGHT_PX,
  measureTextareaContentHeightPx,
} from './messageInputAutosize';
import {
  peekPendingComposerRun,
  subscribePendingComposerRun,
  takePendingComposerRun,
} from './run-in-chatroom/pendingComposerRun';
import { COMPOSER_LIMIT_NOTICE } from './run-in-chatroom/runInChatroomCopy';
import { SendScheduleMenu } from './SendScheduleMenu';
import { ComposerAccessoryButton } from './shared/ComposerAccessoryButton';
import { composerAccessoryRowClassName } from './shared/composerAccessoryButtonStyles';
import { StartWithFavoritesDialog } from '../features/machine-config/components/StartWithFavoritesDialog';
import { composerCheckFailureLine } from '../features/machine-config/favouritesCheckCopy';
import {
  useStartAgentsWithFavorites,
  type StartFavoritesCheckFailure,
} from '../features/machine-config/hooks/useStartAgentsWithFavorites';
import { requestScheduledPrompt } from '../features/scheduled-prompts/stores/scheduledPromptComposerStore';
import { useChatInputFileDrop } from '../hooks/useChatInputFileDrop';
import { useFileReferenceAutocomplete } from '../hooks/useFileReferenceAutocomplete';
import { useStartInNewSessionPreference } from '../hooks/useStartInNewSessionPreference';
import { takePendingComposerFocus } from '../utils/pendingComposerFocus';
import { WorkspaceUploadProgressList } from '../workspace/components/WorkspaceUploadProgressList';
import { setFileTreeAutocompleteVisible } from '../workspace/files/workspaceFileTreeAutocompleteVisible';

import { InlineFeedback } from '@/components/inline-feedback';

// ── Types ────────────────────────────────────────────────────────────────────

export interface MessageInputProps {
  chatroomId: string;
  onRegisterFocus?: (focusFn: () => void) => void;
  /** Available workspace files for @ autocomplete (tagged with workspaceId) */
  files?: FileEntry[];
  /** Whether at least one workspace is registered for @ autocomplete. */
  hasAutocompleteWorkspace?: boolean;
  /** Refreshes autocomplete files when the @ trigger opens. */
  onAtTriggerActivate?: () => void;
  /** Called after a message is successfully sent. */
  onMessageSent?: () => void;
  machineId?: string | null;
  workingDir?: string | null;
  onUploadComplete?: () => void;
  /**
   * Whether this composer takes a pending run for its chatroom. The primary
   * messages composer does; the explorer-split composer does not.
   */
  consumePendingRun?: boolean;
}

// ── Touch detection ──────────────────────────────────────────────────────────

function useIsTouchDevice(): boolean | undefined {
  const [mounted] = useState(() => typeof window !== 'undefined');
  const [isTouch] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
  );
  return mounted ? isTouch : undefined;
}

// ── Send-button schedule gestures ────────────────────────────────────────────

/** Touch press duration that schedules the draft instead of sending it. */
const LONG_PRESS_MS = 500;

/** Finger travel (px) that cancels a long-press, so scrolling does not schedule. */
const LONG_PRESS_MOVE_THRESHOLD_PX = 10;

// ── Draft storage helpers ────────────────────────────────────────────────────

const DRAFT_KEY_PREFIX = 'chatroom-draft:';
const MAX_DRAFTS = 10;

function useEffectiveMaxTextareaHeightPx(): number {
  const [maxHeightPx, setMaxHeightPx] = useState(() => {
    if (typeof window === 'undefined') return MAX_TEXTAREA_HEIGHT_PX;
    return getEffectiveMaxTextareaHeightPx(
      getViewportHeightPx(window.visualViewport?.height, window.innerHeight)
    );
  });

  useEffect(() => {
    const update = () => {
      const viewportHeight = getViewportHeightPx(window.visualViewport?.height, window.innerHeight);
      setMaxHeightPx(getEffectiveMaxTextareaHeightPx(viewportHeight));
    };

    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  return maxHeightPx;
}

interface StoredDraft {
  content: string;
  updatedAt: number;
}

function ComposerAlert({
  message,
  dismissLabel,
  onDismiss,
}: {
  message: string;
  dismissLabel: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="mx-2 mt-1.5 flex items-start gap-1.5 px-2 py-1.5 border-2 border-chatroom-status-error/40 bg-chatroom-status-error/10"
    >
      <AlertTriangle
        size={14}
        className="flex-shrink-0 mt-0.5 text-chatroom-status-error"
        aria-hidden
      />
      <p className="flex-1 text-xs text-chatroom-status-error break-words">{message}</p>
      <button
        type="button"
        onClick={onDismiss}
        className="flex-shrink-0 text-chatroom-status-error/60 hover:text-chatroom-status-error"
        aria-label={dismissLabel}
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}

function parseDraft(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredDraft;
    if (parsed && typeof parsed.content === 'string') return parsed.content;
  } catch {
    return raw;
  }
  return raw;
}

function saveDraft(key: string, content: string) {
  const draft: StoredDraft = { content, updatedAt: Date.now() };
  localStorage.setItem(key, JSON.stringify(draft));
  cleanupOldDrafts(key);
}

function getDraftUpdatedAt(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as StoredDraft;
    return parsed && typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0;
  } catch {
    return 0;
  }
}

function cleanupOldDrafts(currentKey: string) {
  const entries: { key: string; updatedAt: number }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(DRAFT_KEY_PREFIX)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    entries.push({ key, updatedAt: getDraftUpdatedAt(raw) });
  }
  if (entries.length <= MAX_DRAFTS) return;
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const entry of entries.slice(MAX_DRAFTS)) {
    if (entry.key !== currentKey) localStorage.removeItem(entry.key);
  }
}

interface SendFlowArgs {
  text: string;
  sending: boolean;
  chatroomId: string;
  startInNewSession: boolean;
  setStartInNewSession: (value: boolean) => void;
  snippetAttachments: { id: string; fileSource: string; selectedContent: string }[];
  attachedTasks: { id: string }[];
  attachedBacklogItems: { id: string }[];
  attachedMessages: { id: string }[];
  sendMessage: (args: Record<string, unknown>) => Promise<unknown>;
  setSending: (value: boolean) => void;
  setMessage: (value: string) => void;
  setSendError: (value: string | null) => void;
  draftKey: string;
  clearAll: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onMessageSent?: () => void;
}

async function runSendFlow({
  text,
  sending,
  chatroomId,
  startInNewSession,
  setStartInNewSession,
  snippetAttachments,
  attachedTasks,
  attachedBacklogItems,
  attachedMessages,
  sendMessage,
  setSending,
  setMessage,
  setSendError,
  draftKey,
  clearAll,
  textareaRef,
  onMessageSent,
}: SendFlowArgs): Promise<void> {
  if (!text.trim() || sending) return;
  setSending(true);
  try {
    const snippets = snippetAttachments.map((s) => ({
      reference: s.id,
      fileSource: s.fileSource,
      selectedContent: s.selectedContent,
    }));
    const taskEnvelope = createTaskEnvelope({
      sessionPolicy: startInNewSession ? 'new' : 'continue',
    });
    await (sendMessage as (args: Record<string, unknown>) => Promise<unknown>)({
      chatroomId: chatroomId as Id<'chatroom_rooms'>,
      senderRole: 'user',
      content: text.trim(),
      taskEnvelope,
      type: 'message',
      ...(snippets.length > 0 && { attachedSnippets: snippets }),
      ...(attachedTasks.length > 0 && { attachedTaskIds: attachedTasks.map((task) => task.id) }),
      ...(attachedBacklogItems.length > 0 && {
        attachedBacklogItemIds: attachedBacklogItems.map((item) => item.id),
      }),
      ...(attachedMessages.length > 0 && {
        attachedMessageIds: attachedMessages.map((msg) => msg.id),
      }),
    });
    // One-time use: the new-session toggle applies only to the message just sent.
    // Reset it only after the send succeeded, so a failed send keeps it on for the retry.
    if (startInNewSession) setStartInNewSession(false);
    setMessage('');
    setSendError(null);
    localStorage.removeItem(draftKey);
    onMessageSent?.();
    if (
      attachedTasks.length ||
      attachedBacklogItems.length ||
      attachedMessages.length ||
      snippetAttachments.length
    )
      clearAll();
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setTimeout(() => textareaRef.current?.focus(), 0);
    onMessageSent?.();
  } catch (error) {
    console.error('Failed to send message:', error);
    setSendError(
      error instanceof Error && error.message
        ? `Failed to send: ${error.message}`
        : 'Failed to send message. Please try again.'
    );
  } finally {
    setSending(false);
  }
}

// ── Component ────────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
export function MessageInput({
  chatroomId,
  onRegisterFocus,
  files = [],
  hasAutocompleteWorkspace = false,
  onAtTriggerActivate,
  onMessageSent,
  machineId = null,
  workingDir = null,
  onUploadComplete,
  consumePendingRun = true,
}: MessageInputProps) {
  const { startInNewSession, setStartInNewSession } = useStartInNewSessionPreference();
  const draftKey = `chatroom-draft:${chatroomId}`;
  const [message, setMessage] = useState(() => {
    if (typeof window === 'undefined') return '';
    return parseDraft(localStorage.getItem(draftKey)) ?? '';
  });
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [runLimitNotice, setRunLimitNotice] = useState<string | null>(null);
  const [sketchOpen, setSketchOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formContainerRef = useRef<HTMLDivElement>(null);
  const snippetRefsRef = useRef<string[]>([]);
  const isTouchDevice = useIsTouchDevice();
  const effectiveMaxTextareaHeightPx = useEffectiveMaxTextareaHeightPx();

  // Register focus callback for external callers
  onRegisterFocus?.(() => textareaRef.current?.focus());

  // Prefill from explorer Cmd+I selection
  const { add, remove, clearAll, isAttached } = useAttachments();
  const snippetAttachments = useSnippetAttachments();

  // A run lands with one draft backlog attachment. Take it once, keep existing
  // text, dedupe, and explain a full composer inline. Never send.
  const consumeRun = useCallback(() => {
    const pending = peekPendingComposerRun();
    if (!pending || pending.chatroomId !== chatroomId) return;
    if (takePendingComposerRun() === null) return;
    const { type, id } = pending.attachment;
    if (!isAttached(type, id)) {
      if (!add(pending.attachment)) setRunLimitNotice(COMPOSER_LIMIT_NOTICE);
    }
    textareaRef.current?.focus();
  }, [add, chatroomId, isAttached]);

  useLayoutEffect(() => {
    if (consumePendingRun) consumeRun();
  }, [consumePendingRun, consumeRun]);

  useLayoutEffect(() => {
    if (!consumePendingRun) return;
    return subscribePendingComposerRun(consumeRun);
  }, [consumePendingRun, consumeRun]);

  useLayoutEffect(() => {
    if (takePendingComposerFocus()) {
      textareaRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    snippetRefsRef.current = snippetAttachments.map((s) => s.id);
  }, [snippetAttachments]);

  useEffect(() => {
    return subscribeComposerPrefill((detail) => {
      const { attachment, messageBody } = buildExplorerSelectionPrefill(
        detail.fileSource,
        detail.selectedContent,
        snippetRefsRef.current
      );
      add({
        type: 'snippet',
        id: attachment.reference,
        fileSource: attachment.fileSource,
        selectedContent: attachment.selectedContent,
      });
      setMessage((prev) => (prev.trim() ? `${prev}\n${messageBody}` : messageBody));
      setTimeout(() => textareaRef.current?.focus(), 0);
    });
  }, [add]);

  useEffect(() => {
    return subscribeComposerTextPrefill((detail) => {
      setMessage(detail.content);
      setSendError(null);
      setTimeout(() => textareaRef.current?.focus(), 0);
    });
  }, []);

  // ── Draft persistence ──────────────────────────────────────────────────────
  // Debounced save: write 500ms after the last keystroke, clear when empty
  useEffect(() => {
    const timer = setTimeout(() => {
      if (message) {
        saveDraft(draftKey, message);
      } else {
        localStorage.removeItem(draftKey);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [message, draftKey]);

  // ── Attachments context ────────────────────────────────────────────────────
  const attachedTasks = useTaskAttachments();
  const attachedBacklogItems = useBacklogAttachments();
  const attachedMessages = useMessageAttachments();

  const sendMessage = useSessionMutation(api.messages.sendMessage);

  // ── Auto-resize textarea ───────────────────────────────────────────────────
  const lastTextareaHeightRef = useRef(0);
  const resizeFrameRef = useRef<number | null>(null);

  const applyTextareaHeight = useCallback(
    (textarea: HTMLTextAreaElement) => {
      const nextHeight = measureTextareaContentHeightPx(textarea, effectiveMaxTextareaHeightPx);
      textarea.style.height = `${nextHeight}px`;
      lastTextareaHeightRef.current = nextHeight;
    },
    [effectiveMaxTextareaHeightPx]
  );

  // Sync path: message changes — before paint (no rAF)
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    applyTextareaHeight(textarea);
  }, [message, applyTextareaHeight]);

  // Async path: width changes via ResizeObserver only
  const scheduleResize = useCallback(() => {
    if (resizeFrameRef.current !== null) return;
    resizeFrameRef.current = requestAnimationFrame(() => {
      resizeFrameRef.current = null;
      const textarea = textareaRef.current;
      if (!textarea) return;
      applyTextareaHeight(textarea);
    });
  }, [applyTextareaHeight]);

  useEffect(() => {
    return () => {
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const observer = new ResizeObserver(() => scheduleResize());
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [scheduleResize]);

  // ── Shared @ file reference autocomplete (after resize is set up) ──────
  const fileAutocomplete = useFileReferenceAutocomplete({
    files,
    hasWorkspace: hasAutocompleteWorkspace,
    onAtTriggerActivate,
    textareaRef,
    anchorRef: formContainerRef,
    text: message,
    onTextChange: (v) => {
      setMessage(v);
      setSendError(null);
    },
  });

  useEffect(() => {
    setFileTreeAutocompleteVisible(fileAutocomplete.autocompleteState.visible);
    return () => setFileTreeAutocompleteVisible(false);
  }, [fileAutocomplete.autocompleteState.visible]);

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
    message,
    setMessage,
    textareaRef,
    onUploadComplete,
  });

  const hasActiveUploads = uploadJobs.some(
    (job) => job.phase === 'uploading' || job.phase === 'finalizing'
  );

  // ── Send logic ─────────────────────────────────────────────────────────────
  const doSend = useCallback(
    async (text: string) => {
      await runSendFlow({
        text,
        sending,
        chatroomId,
        startInNewSession,
        setStartInNewSession,
        snippetAttachments,
        attachedTasks,
        attachedBacklogItems,
        attachedMessages,
        sendMessage: sendMessage as unknown as (args: Record<string, unknown>) => Promise<unknown>,
        setSending,
        setMessage,
        setSendError,
        draftKey,
        clearAll,
        textareaRef,
        onMessageSent,
      });
    },
    [
      sending,
      sendMessage,
      chatroomId,
      attachedTasks,
      attachedBacklogItems,
      attachedMessages,
      snippetAttachments,
      clearAll,
      draftKey,
      onMessageSent,
      startInNewSession,
      setStartInNewSession,
    ]
  );

  const pendingTextRef = useRef<string | null>(null);
  const [wakeNotice, setWakeNotice] = useState<StartFavoritesCheckFailure | null>(null);
  const wakeFlow = useStartAgentsWithFavorites({
    chatroomId,
    planMode: 'wake',
    onAttemptStart: () => setWakeNotice(null),
    start: async ({ checkFailure }) => {
      const text = pendingTextRef.current;
      pendingTextRef.current = null;
      if (text === null) return;
      await doSend(text);
      if (checkFailure) setWakeNotice(checkFailure);
    },
  });

  const handleSubmit = useCallback(() => {
    if (!message.trim() || sending || hasActiveUploads || wakeFlow.isBusy) return;
    pendingTextRef.current = message;
    wakeFlow.requestStart();
  }, [message, sending, hasActiveUploads, wakeFlow.isBusy, wakeFlow.requestStart]);

  // ── Input handlers ─────────────────────────────────────────────────────────
  const handleChange = fileAutocomplete.handleTextareaChange;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (fileAutocomplete.handleAutocompleteKeyDown(e)) return;
      if (e.key !== 'Enter' || e.shiftKey) return;
      // Cmd/Ctrl+Enter sends on every device. iPadOS cannot tell a hardware keyboard from the
      // on-screen one, so the chord is the send key on touch devices too.
      const isSendChord = e.metaKey || e.ctrlKey;
      // Plain Enter on touch devices inserts a newline (unchanged behaviour).
      if (isTouchDevice && !isSendChord) return;
      e.preventDefault();
      if (hasActiveUploads) return;
      handleSubmit();
    },
    [fileAutocomplete, handleSubmit, hasActiveUploads, isTouchDevice]
  );

  const handleFileSelect = fileAutocomplete.handleFileSelect;

  // ── Send button: click sends; right-click / long-press schedules ───────────
  const hasAttachments =
    attachedTasks.length > 0 ||
    attachedBacklogItems.length > 0 ||
    attachedMessages.length > 0 ||
    snippetAttachments.length > 0;

  const handleRemoveSnippet = useCallback(
    (reference: string) => {
      remove('snippet', reference);
      setMessage((t) =>
        t.replace(renderInlineReference(reference), '').replace(/\n\n+/g, '\n').trim()
      );
    },
    [remove]
  );

  const canSend = message.trim().length > 0 && !sending && !hasActiveUploads && !wakeFlow.isBusy;

  const handleWakeCancel = useCallback(() => {
    pendingTextRef.current = null;
    wakeFlow.dialogProps.onCancel();
    setTimeout(() => textareaRef.current?.focus(), 0);
  }, [wakeFlow.dialogProps.onCancel]);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextSendClickRef = useRef(false);
  const sendButtonRef = useRef<HTMLButtonElement | null>(null);
  const scheduleMenuRestoreFocusRef = useRef<HTMLElement | null>(null);
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  // Never leave a pending timer behind if the composer unmounts mid-press.
  useEffect(() => clearLongPress, [clearLongPress]);

  const requestSchedule = useCallback(() => {
    if (!canSend) return;
    requestScheduledPrompt(
      {
        prompt: message.trim(),
        hasAttachments,
        policy: { sessionPolicy: startInNewSession ? 'new' : 'continue' },
      },
      () => {
        setMessage('');
        setSendError(null);
      }
    );
  }, [canSend, message, hasAttachments, startInNewSession]);

  /** Open the one-item schedule menu, remembering where focus came from. */
  const openScheduleMenu = useCallback(() => {
    if (!canSend) return;
    const active = document.activeElement;
    scheduleMenuRestoreFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : sendButtonRef.current;
    setScheduleMenuOpen(true);
  }, [canSend]);

  // A disabled send button must never leave the menu open.
  useEffect(() => {
    if (!canSend) setScheduleMenuOpen(false);
  }, [canSend]);

  const handleSendClick = useCallback(() => {
    // A long-press already opened the schedule form; the release's click must
    // not also send. Reset so the next click behaves normally.
    if (suppressNextSendClickRef.current) {
      suppressNextSendClickRef.current = false;
      return;
    }
    handleSubmit();
  }, [handleSubmit]);

  const handleSendContextMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      // Also reached by Shift+F10 / the Menu key on the focused button.
      e.preventDefault();
      openScheduleMenu();
    },
    [openScheduleMenu]
  );

  const handleSendPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      suppressNextSendClickRef.current = false;
      if (e.pointerType === 'mouse' || !canSend) return;
      clearLongPress();
      longPressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        suppressNextSendClickRef.current = true;
        openScheduleMenu();
      }, LONG_PRESS_MS);
    },
    [canSend, clearLongPress, openScheduleMenu]
  );

  const handleSendPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin) return;
      const moved = Math.hypot(e.clientX - origin.x, e.clientY - origin.y);
      if (moved > LONG_PRESS_MOVE_THRESHOLD_PX) clearLongPress();
    },
    [clearLongPress]
  );

  const handleSendPointerEnd = clearLongPress;

  return (
    <div
      ref={formContainerRef}
      data-main-chat-composer
      className={`relative bg-chatroom-bg-surface backdrop-blur-xl${isDragging ? ' ring-2 ring-chatroom-accent/60' : ''}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* @ file reference autocomplete dropdown */}
      <FileReferenceAutocomplete
        results={fileAutocomplete.autocompleteState.results}
        selectedIndex={fileAutocomplete.autocompleteState.selectedIndex}
        position={fileAutocomplete.autocompleteState.position}
        onSelect={handleFileSelect}
        onHoverItem={fileAutocomplete.setSelectedIndex}
        visible={fileAutocomplete.autocompleteState.visible}
      />

      {/* Attachment chips row */}
      {hasAttachments && (
        <div className="flex flex-wrap gap-1.5 px-2 pt-1.5 pb-0.5">
          {attachedTasks.map((task) => (
            <AttachedTaskChip
              key={task.id}
              mode="editable"
              taskId={task.id}
              content={task.content}
              onRemove={() => remove('task', task.id)}
            />
          ))}
          {attachedBacklogItems.map((item) => (
            <AttachedBacklogItemChip
              key={item.id}
              mode="editable"
              chatroomId={chatroomId as Id<'chatroom_rooms'>}
              itemId={item.id}
              content={item.content}
              onRemove={() => remove('backlog', item.id)}
            />
          ))}
          {attachedMessages.map((msg) => (
            <AttachedMessageChip
              key={msg.id}
              mode="editable"
              messageId={msg.id}
              content={msg.content}
              senderRole={msg.senderRole}
              onRemove={() => remove('message', msg.id)}
            />
          ))}
          {snippetAttachments.map((s) => (
            <AttachedSnippetChip
              key={s.id}
              mode="editable"
              reference={s.id}
              fileSource={s.fileSource}
              selectedContent={s.selectedContent}
              onRemove={() => handleRemoveSnippet(s.id)}
            />
          ))}
        </div>
      )}

      {/* Inline composer alerts */}
      {sendError && (
        <ComposerAlert
          message={sendError}
          dismissLabel="Dismiss send error"
          onDismiss={() => setSendError(null)}
        />
      )}
      {attachError && (
        <ComposerAlert
          message={attachError}
          dismissLabel="Dismiss attach error"
          onDismiss={dismissAttachError}
        />
      )}
      {runLimitNotice && (
        <InlineFeedback
          feedback={{ id: 1, tone: 'warning', message: runLimitNotice }}
          onDismiss={() => setRunLimitNotice(null)}
          data-testid="composer-run-attachment-notice"
          className="mx-2 mt-1.5"
        />
      )}
      {wakeNotice && !sendError ? (
        <InlineFeedback
          feedback={{
            id: wakeNotice === 'timeout' ? 1 : wakeNotice === 'error' ? 2 : 3,
            tone: 'warning',
            message: composerCheckFailureLine(wakeNotice),
          }}
          onDismiss={() => setWakeNotice(null)}
          data-testid="composer-favourites-not-checked"
          className="mx-2 mt-1.5"
        />
      ) : null}

      <WorkspaceUploadProgressList jobs={uploadJobs} embedded onDismiss={dismissUploadJob} />

      {/* Add attachment */}
      <div className={composerAccessoryRowClassName}>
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
          disabled={sending || wakeFlow.isBusy}
          onPickFile={handleAttachClick}
          onPickSketch={() => setSketchOpen(true)}
          trigger={
            <ComposerAccessoryButton
              aria-label="Add attachment"
              icon={<Paperclip size={14} aria-hidden />}
            >
              Add Attachment
            </ComposerAccessoryButton>
          }
        />
        <SketchDialog
          open={sketchOpen}
          onOpenChange={setSketchOpen}
          onSave={(file) => attachFiles([file])}
        />
      </div>

      {/* Input row */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 w-full">
        {/* Textarea wrapper: border + flex-1 min-w-0 */}
        <div className="flex-1 min-w-0 rounded-none border-2 border-chatroom-border bg-chatroom-bg-primary overflow-hidden">
          <textarea
            ref={textareaRef}
            value={message}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="Type a message..."
            disabled={sending || wakeFlow.isBusy}
            rows={1}
            className="block w-full self-start bg-transparent border-none outline-none text-sm text-chatroom-text-primary placeholder:text-chatroom-text-muted px-2 py-1.5 resize-none overflow-y-auto"
            style={{ maxHeight: `${effectiveMaxTextareaHeightPx}px` }}
          />
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-0.5 flex-shrink-0">
          {/* Send button: icon-only, circular */}
          <button
            ref={sendButtonRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={scheduleMenuOpen}
            aria-busy={wakeFlow.isBusy || sending}
            aria-label={wakeFlow.isBusy ? 'Checking favourite models' : 'Send message'}
            title={
              wakeFlow.isBusy
                ? 'Checking favourite models…'
                : 'Right-click or long-press to schedule'
            }
            onClick={handleSendClick}
            onContextMenu={handleSendContextMenu}
            onPointerDown={handleSendPointerDown}
            onPointerUp={handleSendPointerEnd}
            onPointerLeave={handleSendPointerEnd}
            onPointerCancel={handleSendPointerEnd}
            onPointerMove={handleSendPointerMove}
            disabled={!canSend}
            onMouseDown={(e) => {
              // Prevent focus from leaving the textarea on click
              e.preventDefault();
            }}
            className="rounded-none w-8 h-8 flex-shrink-0 flex items-center justify-center transition-all duration-100 bg-chatroom-accent text-chatroom-bg-primary hover:bg-chatroom-text-secondary disabled:opacity-40 disabled:cursor-not-allowed select-none [-webkit-touch-callout:none]"
          >
            {wakeFlow.isBusy ? (
              <Loader2 size={16} className="animate-spin" aria-hidden />
            ) : (
              <ArrowUp size={16} />
            )}
          </button>
        </div>
      </div>

      <StartWithFavoritesDialog
        {...wakeFlow.dialogProps}
        context="message"
        onCancel={handleWakeCancel}
        finalFocusRef={textareaRef}
      />

      <SendScheduleMenu
        open={scheduleMenuOpen}
        onOpenChange={setScheduleMenuOpen}
        anchorRef={sendButtonRef}
        restoreFocusRef={scheduleMenuRestoreFocusRef}
        onSchedule={requestSchedule}
      />
    </div>
  );
}
