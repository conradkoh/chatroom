'use client';

import { memo, useEffect, useState, useRef } from 'react';

import { detectLanguage, MAX_FILE_SIZE } from './language-detection';
import { useHighlighter } from './useHighlighter';

interface SyntaxHighlighterProps {
  code: string;
  path: string;
  /** If true, renders line numbers alongside the code */
  lineNumbers?: boolean;
  /**
   * If true, wraps long lines inside the container width and breaks long
   * unbroken tokens instead of scrolling horizontally. Off by default so
   * inline markdown code blocks keep their horizontal scrolling. With
   * `lineNumbers`, each number stays beside the first visual row of its
   * source line when the line wraps onto extra rows.
   */
  wrapLines?: boolean;
  className?: string;
}

const WRAP_LINES_CLASS_NAME =
  'whitespace-pre-wrap [overflow-wrap:anywhere] [&>pre]:whitespace-pre-wrap ' +
  '[&>pre]:[overflow-wrap:anywhere] [&>pre]:overflow-x-visible';

// Shiki renders one `.line` span per source line. Making each span a block
// with a left gutter lets wrapped rows indent under the code, and a CSS
// counter on `::before` puts the number beside the first visual row only,
// so numbers cannot drift when a line wraps. `min-h-[1lh]` keeps blank
// lines (empty `.line` spans) at full line height.
const WRAPPED_LINE_NUMBER_CLASS_NAME = [
  '[counter-reset:syntax-line]',
  '[&_.line]:block',
  '[&_.line]:relative',
  '[&_.line]:min-h-[1lh]',
  '[&_.line]:pl-[3.5rem]',
  '[&_.line::before]:absolute',
  '[&_.line::before]:left-0',
  '[&_.line::before]:top-0',
  '[&_.line::before]:bottom-0',
  '[&_.line::before]:box-border',
  '[&_.line::before]:w-[3.5rem]',
  '[&_.line::before]:border-r',
  '[&_.line::before]:border-chatroom-border',
  '[&_.line::before]:bg-chatroom-bg-primary',
  '[&_.line::before]:pr-3',
  '[&_.line::before]:pt-[3px]',
  '[&_.line::before]:text-right',
  '[&_.line::before]:select-none',
  '[&_.line::before]:font-mono',
  '[&_.line::before]:text-[10px]',
  '[&_.line::before]:leading-[1.625]',
  '[&_.line::before]:text-chatroom-text-muted',
  '[&_.line::before]:[counter-increment:syntax-line]',
  '[&_.line::before]:[content:counter(syntax-line)]',
].join(' ');

export const SyntaxHighlighter = memo(function SyntaxHighlighter({
  code,
  path,
  lineNumbers = false,
  wrapLines = false,
  className = '',
}: SyntaxHighlighterProps) {
  const { status, highlight } = useHighlighter();
  const [html, setHtml] = useState<string | null>(null);
  const latestRequest = useRef(0);

  const shouldHighlight =
    code.length <= MAX_FILE_SIZE && detectLanguage(path) !== null && status !== 'error';

  const wrapperClassName = [
    className,
    '[&_.shiki]:bg-transparent',
    wrapLines ? WRAP_LINES_CLASS_NAME : '',
  ]
    .filter(Boolean)
    .join(' ');

  useEffect(() => {
    if (!shouldHighlight) {
      setHtml(null);
      return;
    }

    if (status !== 'ready') return;

    const requestId = ++latestRequest.current;
    let cancelled = false;

    highlight(code, path).then((result) => {
      if (cancelled || requestId !== latestRequest.current) return;
      setHtml(result);
    });

    return () => {
      cancelled = true;
    };
  }, [code, path, status, shouldHighlight, highlight]);

  if (!shouldHighlight || html === null) {
    if (lineNumbers) {
      return (
        <PlainTextWithLineNumbers code={code} className={wrapperClassName} wrapLines={wrapLines} />
      );
    }
    return (
      <pre className={wrapperClassName}>
        <code>{code}</code>
      </pre>
    );
  }

  if (lineNumbers) {
    return (
      <HighlightedWithLineNumbers
        code={code}
        html={html}
        className={wrapperClassName}
        wrapLines={wrapLines}
      />
    );
  }

  return <div className={wrapperClassName} dangerouslySetInnerHTML={{ __html: html }} />;
});

function HighlightedWithLineNumbers({
  code,
  html,
  className,
  wrapLines,
}: {
  code: string;
  html: string;
  className: string;
  wrapLines: boolean;
}) {
  // The escaped-text fallback from `useHighlighter` has no shiki `<pre>`
  // and no `.line` spans, so the gutter counter cannot number its lines.
  // Render the plain gutter rows for that rare path instead, so wrapped
  // lines keep their numbers beside the first visual row.
  const hasShikiPre = html.includes('<pre');
  if (wrapLines && !hasShikiPre) {
    return <PlainTextWithLineNumbers code={code} className={className} wrapLines />;
  }
  if (wrapLines) {
    return (
      <div
        className={`${className} ${WRAPPED_LINE_NUMBER_CLASS_NAME}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <>
      <div className="sticky left-0 select-none border-r border-chatroom-border bg-chatroom-bg-primary py-4 pr-3 pl-2 text-right w-[3.5rem] shrink-0">
        {code.split('\n').map((_, i) => (
          <div
            key={i}
            className="text-[10px] font-mono text-chatroom-text-muted leading-relaxed"
            style={{ lineHeight: '1.625' }}
          >
            {i + 1}
          </div>
        ))}
      </div>
      <div className={className} dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
}

function PlainTextWithLineNumbers({
  code,
  className,
  wrapLines = false,
}: {
  code: string;
  className: string;
  wrapLines?: boolean;
}) {
  if (wrapLines) {
    // One gutter row per source line mirrors the highlighted gutter layout,
    // so the plain fallback and the highlighted render align identically.
    // Blank lines render a single space so the row keeps its height.
    return (
      <pre className={className}>
        <code>
          {code.split('\n').map((line, i) => (
            <span key={i} className="relative block pl-[3.5rem]">
              <span
                aria-hidden="true"
                className="absolute top-0 bottom-0 left-0 box-border w-[3.5rem] border-r border-chatroom-border bg-chatroom-bg-primary pt-[3px] pr-3 text-right font-mono text-[10px] leading-[1.625] text-chatroom-text-muted select-none"
              >
                {i + 1}
              </span>
              {line === '' ? ' ' : line}
            </span>
          ))}
        </code>
      </pre>
    );
  }
  return (
    <>
      <div className="sticky left-0 select-none border-r border-chatroom-border bg-chatroom-bg-primary py-4 pr-3 pl-2 text-right w-[3.5rem] shrink-0">
        {code.split('\n').map((_, i) => (
          <div key={i} className="text-[10px] font-mono text-chatroom-text-muted leading-relaxed">
            {i + 1}
          </div>
        ))}
      </div>
      <pre className={className}>
        <code>{code}</code>
      </pre>
    </>
  );
}
