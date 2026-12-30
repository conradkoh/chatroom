'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  applyImportSuggestion,
  detectImportContext,
  suggestImportPaths,
  type ImportContext,
} from './codesketchImportPaths';

import { Button } from '@/components/ui/button';
import { MAX_FILE_SIZE } from '@/modules/chatroom/workspace/file-renderers/language-detection';
import { useHighlighter } from '@/modules/chatroom/workspace/file-renderers/useHighlighter';

export type CodeSketchCodeEditorProps = {
  path: string;
  value: string;
  sketchFilePaths: readonly string[];
  onChange: (value: string) => void;
};

export function CodeSketchCodeEditor({ path, value, sketchFilePaths, onChange }: CodeSketchCodeEditorProps) {
  const { status, highlight } = useHighlighter();
  const [html, setHtml] = useState('');
  const [context, setContext] = useState<ImportContext | null>(null);
  const [suppressed, setSuppressed] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (status !== 'ready' || value.length > MAX_FILE_SIZE) {
      setHtml('');
      return;
    }
    const timer = setTimeout(() => {
      const source = value.endsWith('\n') ? value + ' ' : value;
      void highlight(source, path).then(setHtml).catch(() => setHtml(''));
    }, 150);
    return () => clearTimeout(timer);
  }, [value, path, status, highlight]);

  const suggestions = useMemo(() => {
    if (!context || suppressed) return [];
    return suggestImportPaths(sketchFilePaths, context.token, path);
  }, [context, suppressed, sketchFilePaths, path]);

  const updateContext = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    setSuppressed(false);
    setContext(detectImportContext(el.value, el.selectionStart ?? el.value.length));
  }, []);

  const pickSuggestion = useCallback(
    (suggestion: string) => {
      const el = textareaRef.current;
      if (!el || !context) return;
      const applied = applyImportSuggestion(el.value, context, suggestion);
      onChange(applied.value);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(applied.caret, applied.caret);
        setContext(detectImportContext(applied.value, applied.caret));
      });
    },
    [context, onChange]
  );

  const handleScroll = () => {
    const ta = textareaRef.current;
    const pre = preRef.current;
    if (ta && pre) {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setSuppressed(true);
      setContext(null);
      return;
    }
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      const first = document.querySelector<HTMLButtonElement>('[data-codesketch-suggestion]');
      first?.focus();
    }
  };

  const isReady = status === 'ready' && html.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        {isReady ? (
          <pre
            ref={preRef}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: html }}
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
            setContext(detectImportContext(e.target.value, e.target.selectionStart ?? e.target.value.length));
          }}
          onKeyDown={handleKeyDown}
          placeholder="Start typing code."
          aria-label={`Edit ${path}`}
          className={
            isReady
              ? 'absolute inset-0 resize-none whitespace-pre overflow-auto bg-transparent p-4 font-mono text-[13px] leading-6 text-transparent caret-chatroom-text-primary outline-none'
              : 'absolute inset-0 resize-none whitespace-pre overflow-auto bg-transparent p-4 font-mono text-[13px] leading-6 text-chatroom-text-primary caret-chatroom-text-primary outline-none'
          }
        />
      </div>
      {context && suggestions.length > 0 ? (
        <div
          className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-t border-chatroom-border px-2"
          role="group"
          aria-label="Import path suggestions"
        >
          <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            Insert
          </span>
          {suggestions.map((s, idx) => (
            <Button
              key={s}
              variant="outline"
              size="xs"
              data-codesketch-suggestion=""
              onClick={() => pickSuggestion(s)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const btns = document.querySelectorAll<HTMLButtonElement>('[data-codesketch-suggestion]');
                  btns[Math.min(idx + 1, btns.length - 1)]?.focus();
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  if (idx === 0) textareaRef.current?.focus();
                  else {
                    const btns = document.querySelectorAll<HTMLButtonElement>('[data-codesketch-suggestion]');
                    btns[idx - 1]?.focus();
                  }
                } else if (e.key === 'ArrowUp' && idx === 0) {
                  e.preventDefault();
                  textareaRef.current?.focus();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setSuppressed(true);
                  setContext(null);
                  textareaRef.current?.focus();
                }
              }}
            >
              {s}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
