'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  applyImportSuggestion,
  detectImportContext,
  suggestImportPaths,
  type ImportContext,
} from './codesketchImportPaths';
import { applyEnterIndentation } from './codesketchIndent';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MAX_FILE_SIZE } from '@/modules/chatroom/workspace/file-renderers/language-detection';
import { useHighlighter } from '@/modules/chatroom/workspace/file-renderers/useHighlighter';

export type CodeSketchCodeEditorProps = {
  path: string;
  value: string;
  sketchFilePaths: readonly string[];
  onChange: (value: string) => void;
};

type HighlightState = { source: string; html: string };
type CaretAnchor = { top: number; left: number };

/** Debounce highlight work so typing never waits on a full re-highlight. */
const HIGHLIGHT_DEBOUNCE_MS = 300;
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

// fallow-ignore-next-line complexity
export const CodeSketchCodeEditor = memo(function CodeSketchCodeEditor({
  path,
  value,
  sketchFilePaths,
  onChange,
}: CodeSketchCodeEditorProps) {
  const { status, highlight } = useHighlighter();
  const [highlightState, setHighlightState] = useState<HighlightState>({ source: '', html: '' });
  const [context, setContext] = useState<ImportContext | null>(null);
  const [suppressed, setSuppressed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [anchor, setAnchor] = useState<CaretAnchor>({ top: 0, left: 0 });
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightTokenRef = useRef(0);
  const highlightStateRef = useRef(highlightState);
  highlightStateRef.current = highlightState;

  const source = value.endsWith('\n') ? value + ' ' : value;

  useEffect(() => {
    if (status !== 'ready' || value.length > MAX_FILE_SIZE) return;
    if (highlightStateRef.current.source === source) return;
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
  }, [value, source, path, status, highlight]);

  const suggestions = useMemo(() => {
    if (!context || suppressed) return [];
    return suggestImportPaths(sketchFilePaths, context.token, path);
  }, [context, suppressed, sketchFilePaths, path]);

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
    setSuppressed(false);
    setActiveIndex(0);
    refreshContext(el);
  }, [refreshContext]);

  const pickSuggestion = useCallback(
    (suggestion: string) => {
      const el = textareaRef.current;
      if (!el || !context) return;
      const applied = applyImportSuggestion(el.value, context, suggestion);
      onChange(applied.value);
      setActiveIndex(0);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(applied.caret, applied.caret);
        setAnchor(caretAnchorFor(el, applied.caret, POPUP_HEIGHT_PX));
        setContext(detectImportContext(applied.value, applied.caret));
      });
    },
    [context, onChange]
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
    if (suggestions.length === 0 || activeSuggestionIndex < 0) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      setSuppressed(true);
      setContext(null);
      return true;
    }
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
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pickSuggestion(suggestions[activeSuggestionIndex] ?? suggestions[0] ?? '');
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
    onChange(indented.value);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(indented.caret, indented.caret);
    });
    return true;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (handleSuggestionKey(e)) return;
    handleEnterKey(e);
  };

  const isFresh = highlightState.source === source && highlightState.html.length > 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        {isFresh ? (
          <pre
            ref={preRef}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: highlightState.html }}
            className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre p-4 font-mono text-[13px] leading-6 text-chatroom-text-primary [&_.shiki]:bg-transparent"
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
          onSelect={updateContext}
          onClick={updateContext}
          onChange={(e) => {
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
      {context && suggestions.length > 0 ? (
        <div
          data-codesketch-suggestions=""
          style={{ top: anchor.top, left: anchor.left }}
          className="z-20 flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-chatroom-border px-2 py-1.5 lg:absolute lg:w-64 lg:flex-col lg:items-stretch lg:gap-0.5 lg:overflow-visible lg:border lg:border-chatroom-border lg:bg-chatroom-bg-primary lg:p-1 lg:shadow-lg"
          role="group"
          aria-label="Import path suggestions"
        >
          <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted lg:px-1">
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
        </div>
      ) : null}
    </div>
  );
});
