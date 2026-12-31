import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createHighlighter, type Highlighter } from 'shiki';

import { detectLanguage, MAX_FILE_SIZE } from './language-detection';

export type HighlighterStatus = 'idle' | 'loading' | 'ready' | 'error';

let highlighterPromise: Promise<Highlighter> | null = null;

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: ['github-light', 'github-dark'],
      langs: ['ts', 'tsx', 'js', 'jsx', 'json', 'md'],
    });
  }
  return highlighterPromise;
}

interface UseHighlighterResult {
  status: HighlighterStatus;
  highlight: (code: string, path: string) => Promise<string>;
  /**
   * Synchronous highlight for callers that must land HTML in the same
   * render as a text change. Returns `null` when the highlighter is not
   * ready, the language is not loaded yet, the code exceeds
   * `MAX_FILE_SIZE`, or rendering throws. Callers fall back to
   * `highlight` (the debounced async path) on `null`.
   */
  highlightSync: (code: string, path: string) => string | null;
}

/** Render highlighted HTML with the shared light/dark dual-theme options. */
function renderHighlightedHtml(hl: Highlighter, lang: string, code: string): string {
  return hl.codeToHtml(code, {
    lang,
    themes: {
      light: 'github-light',
      dark: 'github-dark',
    },
    defaultColor: 'light-dark()',
    colorsRendering: 'none',
    transformers: [
      {
        name: 'remove-bg',
        pre(node) {
          if (typeof node.properties.style === 'string') {
            node.properties.style = node.properties.style
              .replace(/background-color\s*:\s*[^;]+;?/gi, '')
              .replace(/--shiki-(?:light|dark)-bg\s*:\s*[^;]+;?/gi, '')
              .trim();
            if (!node.properties.style) delete node.properties.style;
          }
        },
        code(node) {
          if (typeof node.properties.style === 'string') {
            node.properties.style = node.properties.style
              .replace(/background-color\s*:\s*[^;]+;?/gi, '')
              .trim();
            if (!node.properties.style) delete node.properties.style;
          }
        },
      },
    ],
  });
}

/** Return the shared highlighter, creating and caching it on first use. */
async function resolveHighlighter(hlRef: RefObject<Highlighter | null>): Promise<Highlighter> {
  if (hlRef.current) return hlRef.current;
  const hl = await getHighlighter();
  hlRef.current = hl;
  return hl;
}

/** Load a non-eager language on demand. Report whether loading succeeded. */
async function loadLanguageIfNeeded(hl: Highlighter, lang: string): Promise<boolean> {
  try {
    await hl.loadLanguage(lang as Parameters<Highlighter['loadLanguage']>[0]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Render synchronously when possible. Return `null` above the size cap,
 * for an unknown path, or before the language is loaded; `codeToHtml`
 * throws for an unloaded language, so callers must not call it blindly.
 */
function renderHighlightedHtmlSync(hl: Highlighter, lang: string, code: string): string | null {
  if (code.length > MAX_FILE_SIZE) return null;
  if (!hl.getLoadedLanguages().includes(lang)) return null;
  try {
    return renderHighlightedHtml(hl, lang, code);
  } catch {
    return null;
  }
}

export function useHighlighter(): UseHighlighterResult {
  const [status, setStatus] = useState<HighlighterStatus>('idle');
  const hlRef = useRef<Highlighter | null>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    if (loadingRef.current || hlRef.current) return;
    loadingRef.current = true;
    setStatus('loading');
    getHighlighter()
      .then((hl) => {
        hlRef.current = hl;
        setStatus('ready');
      })
      .catch(() => {
        setStatus('error');
      });
  }, []);

  const highlight = useCallback(async (code: string, path: string): Promise<string> => {
    if (code.length > MAX_FILE_SIZE) return escapeHtml(code);
    const detected = detectLanguage(path);
    if (!detected) return escapeHtml(code);
    const hl = await resolveHighlighter(hlRef);
    if (!detected.isEager && !(await loadLanguageIfNeeded(hl, detected.lang))) {
      return escapeHtml(code);
    }
    return renderHighlightedHtml(hl, detected.lang, code);
  }, []);

  const highlightSync = useCallback((code: string, path: string): string | null => {
    const hl = hlRef.current;
    const detected = detectLanguage(path);
    if (!hl || !detected) return null;
    return renderHighlightedHtmlSync(hl, detected.lang, code);
  }, []);

  return { status, highlight, highlightSync };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
