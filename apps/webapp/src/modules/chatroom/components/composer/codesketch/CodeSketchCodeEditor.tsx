'use client';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  applyPairBackspace,
  applyTypedPair,
  dedentSelectedLines,
  deleteSelectedLines,
  duplicateSelectedLines,
  indentSelectedLines,
  insertLineAbove,
  insertLineBelow,
  moveSelectedLines,
  smartHomeCaret,
  toggleLineComments,
  type TextEdit,
  type TextSelection,
} from './codesketchEditing';
import {
  createEditorHistory,
  recordHistory,
  redoHistory,
  undoHistory,
  type EditorHistory,
  type EditorSnapshot,
} from './codesketchHistory';
import {
  applyImportSuggestion,
  caretAfterAcceptedImport,
  detectImportContext,
  hasImportSuggestionQuery,
  suggestImportPaths,
  type ImportContext,
} from './codesketchImportPaths';
import { applyEnterIndentation } from './codesketchIndent';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MAX_FILE_SIZE } from '@/modules/chatroom/workspace/file-renderers/language-detection';
import {
  useHighlighter,
  type HighlighterStatus,
} from '@/modules/chatroom/workspace/file-renderers/useHighlighter';

export type CodeSketchCodeEditorProps = {
  path: string;
  value: string;
  sketchFilePaths: readonly string[];
  onChange: (value: string) => void;
  /** Flush the pending progressive draft save now (Ctrl+S). */
  onFlushRequest?: () => void | Promise<unknown>;
  /** Focus the textarea once on mount (set only for a just-created file). */
  autoFocusOnMount?: boolean;
  /** Called after the mount focus lands, so the parent clears its request. */
  onMountFocused?: () => void;
};

type HighlightState = { source: string; html: string };
type CaretAnchor = { top: number; left: number };

/** Debounce highlight work so typing never waits on a full re-highlight. */
const HIGHLIGHT_DEBOUNCE_MS = 300;

/**
 * Synchronous highlighting for small files kills the flicker.
 *
 * Why synchronous is safe here: `codeToHtml` is a pure synchronous call
 * once the language is loaded. For a small file it finishes inside the
 * keystroke render, so the fresh HTML lands in the same state update as
 * the text change and no plain-text frame paints. For large files the
 * cost grows linearly, so they keep the 300 ms debounced path below.
 *
 * Assumption: codesketch files stay small, short-lived design proposals,
 * not production files. Nobody pastes a production file into a codesketch
 * and types in it for hours.
 *
 * Cost bought: one full re-highlight per keystroke, on the main thread,
 * during render. Measured with the app's dual-theme `codeToHtml`
 * (github-light + github-dark, Node, interleaved medians): ~1.7 ms at
 * 250 chars, ~5.5 ms at 1,000, ~11 ms at 2,000, ~22 ms at 4,000,
 * ~45 ms at 8,000. 2,000 chars is the largest round size whose p90
 * (~14 ms) stays under one 16.7 ms frame; 4,000 already exceeds it.
 *
 * Removal condition: challenge the assumption above — codesketches grow
 * (large pasted files), typing stutters, or codesketches become a primary
 * editing surface — and delete this branch: this comment block,
 * `SYNC_HIGHLIGHT_MAX_CHARS`, `isWithinSyncHighlightLimit`, the
 * `syncHtml` memo, the `syncHtml !== null` guard in the highlight
 * effect, and the `effectiveHighlight` derivation (keep only
 * `highlightState`). Return to debounce-only, or escalate to token
 * splicing or a real editor component (Monaco/CodeMirror).
 */
// fallow-ignore-next-line unused-export
export const SYNC_HIGHLIGHT_MAX_CHARS = 2_000;

/** Pure size predicate for the synchronous branch above. */
// fallow-ignore-next-line unused-export
export function isWithinSyncHighlightLimit(charCount: number): boolean {
  return charCount <= SYNC_HIGHLIGHT_MAX_CHARS;
}

/**
 * Pure gate for the debounced path: run it only when the synchronous
 * branch produced nothing, the highlighter is ready, the file is within
 * the highlight cap, and the stored HTML is stale.
 */
function shouldDebounceHighlight(args: {
  syncHtml: string | null;
  status: HighlighterStatus;
  valueLength: number;
  storedSource: string;
  source: string;
}): boolean {
  return (
    args.syncHtml === null &&
    args.status === 'ready' &&
    args.valueLength <= MAX_FILE_SIZE &&
    args.storedSource !== args.source
  );
}
const LINE_HEIGHT_PX = 24;
const CHAR_WIDTH_PX = 7.81;
const EDITOR_PADDING_PX = 16;
const POPUP_WIDTH_PX = 264;
const POPUP_HEIGHT_PX = 216;

/** Line and column of the caret, clamped so the popup stays in the editor. */
function caretAnchorFor(el: HTMLTextAreaElement, caret: number, popupHeight: number): CaretAnchor {
  const before = el.value.slice(0, caret);
  const lines = before.split('\n');
  const line = lines.length - 1;
  const column = lines[lines.length - 1]?.length ?? 0;
  const rawLeft = EDITOR_PADDING_PX + column * CHAR_WIDTH_PX - el.scrollLeft;
  const rawTop = EDITOR_PADDING_PX + line * LINE_HEIGHT_PX - el.scrollTop + LINE_HEIGHT_PX;
  const maxLeft = Math.max(0, el.clientWidth - POPUP_WIDTH_PX - 8);
  const maxTop = Math.max(0, el.clientHeight - popupHeight - 8);
  return {
    left: Math.min(Math.max(0, rawLeft), maxLeft),
    top: Math.min(Math.max(0, rawTop), maxTop),
  };
}

/**
 * Infer the selection before a native edit from the common prefix and
 * suffix of the old and new text. Native typing changes one contiguous
 * range, so the changed range in the old text was the prior selection.
 */
// fallow-ignore-next-line complexity
function inferPreviousSelection(oldValue: string, newValue: string): TextSelection {
  let prefix = 0;
  const limit = Math.min(oldValue.length, newValue.length);
  while (prefix < limit && oldValue[prefix] === newValue[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    oldValue[oldValue.length - 1 - suffix] === newValue[newValue.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return { start: prefix, end: oldValue.length - suffix };
}

/**
 * Group key for a native edit, or null for a discrete undo step.
 * Consecutive single-character insertions group together, as do
 * consecutive deletions. A typed space or newline breaks the group.
 */
// fallow-ignore-next-line complexity
function typingGroupFor(oldValue: string, newValue: string): string | null {
  const previous = inferPreviousSelection(oldValue, newValue);
  const inserted = newValue.slice(
    previous.start,
    newValue.length - (oldValue.length - previous.end)
  );
  const deleted = oldValue.slice(previous.start, previous.end);
  if (inserted.length === 1 && !inserted.includes('\n') && inserted !== ' ') {
    return 'typing-insert';
  }
  if (inserted.length === 0 && deleted.length > 0 && !deleted.includes('\n')) {
    return 'typing-delete';
  }
  return null;
}

/**
 * True when the textarea is laid out on screen. Desktop and mobile
 * instances coexist in the DOM; only the visible one may take focus.
 * Layout-free environments (jsdom) report no rects for any element, so
 * there the textarea counts as visible.
 */
function isTextareaVisible(el: HTMLTextAreaElement): boolean {
  if (el.getClientRects().length > 0) return true;
  return document.documentElement.getClientRects().length === 0;
}

/** Focus at position 0 when the textarea may take focus; report success. */
function focusTextareaAtStart(el: HTMLTextAreaElement | null): boolean {
  if (!el || !isTextareaVisible(el)) return false;
  el.focus();
  el.setSelectionRange(0, 0);
  return true;
}

function currentSelection(el: HTMLTextAreaElement): TextSelection {
  const start = el.selectionStart ?? el.value.length;
  return { start, end: el.selectionEnd ?? start };
}

/** True when the textarea selection equals the caret the editor restored. */
function atRestoredSelection(el: HTMLTextAreaElement, restored: TextSelection | null): boolean {
  if (!restored) return false;
  return el.selectionStart === restored.start && el.selectionEnd === restored.end;
}

// fallow-ignore-next-line complexity
export const CodeSketchCodeEditor = memo(function CodeSketchCodeEditor({
  path,
  value,
  sketchFilePaths,
  onChange,
  onFlushRequest,
  autoFocusOnMount = false,
  onMountFocused,
}: CodeSketchCodeEditorProps) {
  const { status, highlight, highlightSync } = useHighlighter();
  const [highlightState, setHighlightState] = useState<HighlightState>({ source: '', html: '' });
  const [context, setContext] = useState<ImportContext | null>(null);
  const [suppressed, setSuppressed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [anchor, setAnchor] = useState<CaretAnchor>({ top: 0, left: 0 });
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingSelectionRef = useRef<EditorSnapshot | null>(null);
  const restoredSelectionRef = useRef<TextSelection | null>(null);
  const highlightTokenRef = useRef(0);
  const highlightStateRef = useRef(highlightState);
  highlightStateRef.current = highlightState;
  const [history, setHistory] = useState<EditorHistory>(createEditorHistory);
  const historyRef = useRef(history);
  historyRef.current = history;

  const storeHistory = useCallback((next: EditorHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  // Restore a programmatic edit's selection in the same commit as the new
  // value, before paint. Consume the pending selection once so a later user
  // caret move is never overwritten.
  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    pendingSelectionRef.current = null;
    if (pending.value !== value) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(pending.selection.start, pending.selection.end);
    restoredSelectionRef.current = pending.selection;
    setAnchor(caretAnchorFor(el, pending.selection.start, POPUP_HEIGHT_PX));
    setContext(detectImportContext(el.value, pending.selection.start));
  }, [value]);

  const source = value.endsWith('\n') ? value + ' ' : value;

  // Synchronous branch (see `SYNC_HIGHLIGHT_MAX_CHARS`): compute fresh
  // highlight HTML during render for small files so it lands in the same
  // update as the text change. `null` (loading, unloaded language, too
  // large, or render failure) falls through to the debounced effect.
  const syncHtml = useMemo(() => {
    if (status !== 'ready' || !isWithinSyncHighlightLimit(source.length)) return null;
    return highlightSync(source, path);
  }, [status, source, path, highlightSync]);

  useEffect(() => {
    if (syncHtml !== null) {
      // Synchronous HTML is already on screen; invalidate any in-flight
      // debounced result for an older source.
      highlightTokenRef.current += 1;
    }
    if (
      !shouldDebounceHighlight({
        syncHtml,
        status,
        valueLength: value.length,
        storedSource: highlightStateRef.current.source,
        source,
      })
    ) {
      return;
    }
    const token = ++highlightTokenRef.current;
    const timer = setTimeout(() => {
      void highlight(source, path)
        .then((html) => {
          if (highlightTokenRef.current === token) setHighlightState({ source, html });
        })
        .catch(() => {
          if (highlightTokenRef.current === token) setHighlightState({ source, html: '' });
        });
    }, HIGHLIGHT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value, source, path, status, highlight, syncHtml]);

  // One-time focus for a just-created file; ordinary selection never sets
  // autoFocusOnMount, so opening an existing file steals no focus.
  useEffect(() => {
    if (autoFocusOnMount && focusTextareaAtStart(textareaRef.current)) onMountFocused?.();
  }, [autoFocusOnMount, onMountFocused]);

  const popupOpen = context !== null && !suppressed && hasImportSuggestionQuery(context.token);
  const suggestions = useMemo(
    () => (popupOpen && context ? suggestImportPaths(sketchFilePaths, context.token, path) : []),
    [popupOpen, context, sketchFilePaths, path]
  );

  const activeSuggestionIndex =
    suggestions.length === 0 ? -1 : Math.min(activeIndex, suggestions.length - 1);

  const refreshContext = useCallback(
    (el: HTMLTextAreaElement) => {
      const caret = el.selectionStart ?? el.value.length;
      const count = suggestions.length;
      setAnchor(caretAnchorFor(el, caret, Math.min(POPUP_HEIGHT_PX, 36 + Math.max(1, count) * 28)));
      setContext(detectImportContext(el.value, caret));
    },
    [suggestions.length]
  );

  const updateContext = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    restoredSelectionRef.current = null;
    setSuppressed(false);
    setActiveIndex(0);
    refreshContext(el);
  }, [refreshContext]);

  /**
   * A browser fires `selectionchange` for the editor's own programmatic caret
   * restore. That event reaches `onSelect` at the restored selection and is
   * not a user caret move, so keep the current popup state.
   */
  const handleSelect = useCallback(() => {
    const el = textareaRef.current;
    if (!el || atRestoredSelection(el, restoredSelectionRef.current)) return;
    updateContext();
  }, [updateContext]);

  /**
   * Apply a programmatic edit: record the pre-edit snapshot for undo,
   * write the new text, then restore focus and the new selection.
   */
  const applyEdit = useCallback(
    (edit: TextEdit) => {
      const el = textareaRef.current;
      if (!el) return;
      storeHistory(
        recordHistory(historyRef.current, {
          value: el.value,
          selection: currentSelection(el),
        })
      );
      pendingSelectionRef.current = { value: edit.value, selection: edit.selection };
      onChange(edit.value);
    },
    [onChange, storeHistory]
  );

  const pickSuggestion = useCallback(
    (suggestion: string) => {
      const el = textareaRef.current;
      if (!el || !context) return;
      const applied = applyImportSuggestion(el.value, context, suggestion);
      const caret = caretAfterAcceptedImport(el.value, context, suggestion);
      setSuppressed(true);
      setActiveIndex(0);
      if (applied.value === el.value) {
        // The token already equals the path: move only the caret, write nothing.
        el.focus();
        el.setSelectionRange(caret, caret);
        restoredSelectionRef.current = { start: caret, end: caret };
        return;
      }
      applyEdit({ value: applied.value, selection: { start: caret, end: caret } });
    },
    [applyEdit, context]
  );

  // fallow-ignore-next-line complexity
  const handleScroll = () => {
    const ta = textareaRef.current;
    const pre = preRef.current;
    if (ta && pre) {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    }
    if (ta) {
      setAnchor(caretAnchorFor(ta, ta.selectionStart ?? ta.value.length, POPUP_HEIGHT_PX));
    }
  };

  // fallow-ignore-next-line complexity
  const handleSuggestionKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    if (!popupOpen) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setSuppressed(true);
      return true;
    }
    if (suggestions.length === 0) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((activeSuggestionIndex + 1) % suggestions.length);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((activeSuggestionIndex - 1 + suggestions.length) % suggestions.length);
      return true;
    }
    if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
      const suggestion = suggestions[activeSuggestionIndex];
      if (suggestion === undefined) return false;
      e.preventDefault();
      pickSuggestion(suggestion);
      return true;
    }
    return false;
  };

  // fallow-ignore-next-line complexity
  const handleEnterKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return false;
    const el = textareaRef.current;
    if (!el) return false;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const indented = applyEnterIndentation(el.value, start, path, end);
    if (!indented) return false;
    e.preventDefault();
    applyEdit({
      value: indented.value,
      selection: { start: indented.caret, end: indented.caret },
    });
    return true;
  };

  const restoreSnapshot = (snapshot: EditorSnapshot) => {
    pendingSelectionRef.current = { value: snapshot.value, selection: snapshot.selection };
    onChange(snapshot.value);
  };

  // fallow-ignore-next-line complexity
  const handleUndoRedoKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = textareaRef.current;
    if (!el) return false;
    const key = e.key.toLowerCase();
    const current: EditorSnapshot = { value: el.value, selection: currentSelection(el) };
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault();
      const result = undoHistory(historyRef.current, current);
      if (result) {
        storeHistory(result.history);
        restoreSnapshot(result.snapshot);
      }
      return true;
    }
    if ((key === 'z' && e.shiftKey) || key === 'y') {
      e.preventDefault();
      const result = redoHistory(historyRef.current, current);
      if (result) {
        storeHistory(result.history);
        restoreSnapshot(result.snapshot);
      }
      return true;
    }
    return false;
  };

  /** Apply a pure text edit when it produces one; report whether it did. */
  const applyPureEdit = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
    edit: TextEdit | null
  ): boolean => {
    if (!edit) return false;
    e.preventDefault();
    if (edit.value === value) {
      // Step-over: only the caret moves; no history entry is recorded.
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(edit.selection.start, edit.selection.end);
      return true;
    }
    applyEdit(edit);
    return true;
  };

  // fallow-ignore-next-line complexity
  const handleModifierLineKeys = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = textareaRef.current;
    if (!el) return false;
    const selection = currentSelection(el);
    const key = e.key.toLowerCase();
    if (key === 'd' && !e.altKey) {
      return applyPureEdit(e, duplicateSelectedLines(el.value, selection));
    }
    if (key === 'k' && e.shiftKey) {
      return applyPureEdit(e, deleteSelectedLines(el.value, selection));
    }
    if (e.key === 'Enter') {
      const edit = e.shiftKey
        ? insertLineAbove(el.value, selection)
        : insertLineBelow(el.value, selection);
      return applyPureEdit(e, edit);
    }
    if (e.key === '/') {
      return applyPureEdit(e, toggleLineComments(el.value, selection, path));
    }
    return false;
  };

  // fallow-ignore-next-line complexity
  const handleAltArrowKeys = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = textareaRef.current;
    if (!el) return false;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false;
    const edit = moveSelectedLines(el.value, currentSelection(el), e.key === 'ArrowUp' ? -1 : 1);
    if (!edit) return false;
    e.preventDefault();
    applyEdit(edit);
    return true;
  };

  // fallow-ignore-next-line complexity
  const handlePlainEditingKeys = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = textareaRef.current;
    if (!el) return false;
    const selection = currentSelection(el);
    if (e.key === 'Tab') {
      const edit = e.shiftKey
        ? dedentSelectedLines(el.value, selection)
        : indentSelectedLines(el.value, selection);
      e.preventDefault();
      if (edit) applyEdit(edit);
      return true;
    }
    if (e.key === 'Home' && !e.shiftKey) {
      e.preventDefault();
      const caret = smartHomeCaret(el.value, selection.start);
      el.setSelectionRange(caret, caret);
      return true;
    }
    if (e.key === 'Home' && e.shiftKey) {
      e.preventDefault();
      const caret = smartHomeCaret(el.value, selection.end);
      el.setSelectionRange(selection.start, caret);
      return true;
    }
    if (e.key === 'Backspace') {
      return applyPureEdit(e, applyPairBackspace(el.value, selection));
    }
    if (e.key.length === 1) {
      return applyPureEdit(e, applyTypedPair(el.value, selection, e.key));
    }
    return false;
  };

  // fallow-ignore-next-line complexity
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const modifier = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (modifier && key === 's' && !e.altKey) {
      e.preventDefault();
      void onFlushRequest?.();
      return;
    }
    if (modifier && !e.altKey && (key === 'z' || key === 'y')) {
      if (handleUndoRedoKey(e)) return;
    }
    if (modifier && !e.altKey) {
      if (handleModifierLineKeys(e)) return;
      return;
    }
    if (e.altKey) {
      if (handleAltArrowKeys(e)) return;
      return;
    }
    if (handleSuggestionKey(e)) return;
    if (handleEnterKey(e)) return;
    handlePlainEditingKeys(e);
  };

  const effectiveHighlight = syncHtml !== null ? { source, html: syncHtml } : highlightState;
  const isFresh = effectiveHighlight.source === source && effectiveHighlight.html.length > 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        {isFresh ? (
          <pre
            ref={preRef}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: effectiveHighlight.html }}
            className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre p-4 font-mono text-[13px] leading-6 text-chatroom-text-primary [&_.shiki]:bg-transparent [&_pre]:font-mono [&_code]:font-mono"
          />
        ) : null}
        <textarea
          ref={textareaRef}
          value={value}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onScroll={handleScroll}
          onSelect={handleSelect}
          onClick={updateContext}
          onChange={(e) => {
            restoredSelectionRef.current = null;
            storeHistory(
              recordHistory(
                historyRef.current,
                { value, selection: inferPreviousSelection(value, e.target.value) },
                typingGroupFor(value, e.target.value)
              )
            );
            onChange(e.target.value);
            setSuppressed(false);
            setActiveIndex(0);
            setContext(
              detectImportContext(e.target.value, e.target.selectionStart ?? e.target.value.length)
            );
            setAnchor(
              caretAnchorFor(
                e.target,
                e.target.selectionStart ?? e.target.value.length,
                POPUP_HEIGHT_PX
              )
            );
          }}
          onKeyDown={handleKeyDown}
          placeholder="Start typing code."
          aria-label={`Edit ${path}`}
          className={
            isFresh
              ? 'absolute inset-0 resize-none whitespace-pre overflow-auto bg-transparent p-4 font-mono text-[13px] leading-6 text-transparent caret-chatroom-text-primary outline-none'
              : 'absolute inset-0 resize-none whitespace-pre overflow-auto bg-transparent p-4 font-mono text-[13px] leading-6 text-chatroom-text-primary caret-chatroom-text-primary outline-none'
          }
        />
      </div>
      {popupOpen ? (
        <div
          data-codesketch-suggestions=""
          style={{ top: anchor.top, left: anchor.left }}
          className="z-20 flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-chatroom-border px-2 py-1.5 lg:absolute lg:w-64 lg:flex-col lg:items-stretch lg:gap-0.5 lg:overflow-visible lg:border lg:border-chatroom-border lg:bg-chatroom-bg-primary lg:p-1 lg:shadow-lg"
          role="group"
          aria-label="Import path suggestions"
        >
          {suggestions.length === 0 ? (
            <p
              data-codesketch-suggestions-empty=""
              className="min-h-6 shrink-0 text-[10px] font-bold uppercase tracking-wider leading-4 text-chatroom-text-muted lg:min-h-0 lg:px-1"
            >
              No matching path
            </p>
          ) : (
            <>
              <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider leading-4 text-chatroom-text-muted lg:px-1">
                Insert
              </span>
              {suggestions.map((suggestion, idx) => (
                <Button
                  key={suggestion}
                  variant="outline"
                  size="xs"
                  data-codesketch-suggestion=""
                  aria-current={idx === activeSuggestionIndex ? 'true' : undefined}
                  className={cn(
                    'shrink-0 lg:w-full lg:justify-start',
                    idx === activeSuggestionIndex && 'bg-chatroom-bg-hover'
                  )}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickSuggestion(suggestion);
                  }}
                >
                  {suggestion}
                </Button>
              ))}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
});
