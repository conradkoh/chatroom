import type { ReactNode } from 'react';
import type { Components } from 'react-markdown';

import { isEmptyParagraphChildren } from '../utils/emptyParagraph';

interface HeadingProps {
  children?: ReactNode;
}

interface ContentProps {
  children?: ReactNode;
}

interface AnchorProps {
  href?: string;
  children?: ReactNode;
}

interface CodeProps {
  children?: ReactNode;
  className?: string;
}

export const markdownComponents: Components = {
  h1: ({ children }: HeadingProps) => (
    <h1 className="scroll-m-20 text-3xl font-semibold tracking-tight text-chatroom-text-primary mb-6 mt-0 pb-2">
      {children}
    </h1>
  ),
  h2: ({ children }: HeadingProps) => (
    <h2 className="scroll-m-20 border-b border-chatroom-border pb-3 text-2xl font-semibold tracking-tight text-chatroom-text-primary mb-4 mt-8 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }: HeadingProps) => (
    <h3 className="scroll-m-20 text-xl font-semibold tracking-tight text-chatroom-text-primary mb-3 mt-6">
      {children}
    </h3>
  ),
  h4: ({ children }: HeadingProps) => (
    <h4 className="scroll-m-20 text-lg font-semibold tracking-tight text-chatroom-text-primary mb-3 mt-5">
      {children}
    </h4>
  ),
  h5: ({ children }: HeadingProps) => (
    <h5 className="scroll-m-20 text-base font-semibold tracking-tight text-chatroom-text-primary mb-2 mt-4">
      {children}
    </h5>
  ),
  h6: ({ children }: HeadingProps) => (
    <h6 className="scroll-m-20 text-sm font-semibold tracking-tight text-chatroom-text-primary mb-2 mt-4">
      {children}
    </h6>
  ),
  p: ({ children }: ContentProps) =>
    isEmptyParagraphChildren(children) ? (
      <p className="leading-7 text-chatroom-text-primary mb-4 min-h-[1.5em]" aria-hidden="true">
        {'\u00A0'}
      </p>
    ) : (
      <p className="leading-7 text-chatroom-text-primary mb-4">{children}</p>
    ),
  ul: ({ children }: ContentProps) => (
    <ul className="list-disc pl-6 mb-6 mt-2 space-y-1 text-chatroom-text-primary [&>li]:leading-7">
      {children}
    </ul>
  ),
  ol: ({ children }: ContentProps) => (
    <ol className="list-decimal pl-6 mb-6 mt-2 space-y-1 text-chatroom-text-primary [&>li]:leading-7">
      {children}
    </ol>
  ),
  li: ({ children }: ContentProps) => <li className="text-chatroom-text-primary">{children}</li>,
  blockquote: ({ children }: ContentProps) => (
    <blockquote className="border-l-4 border-chatroom-border my-6 bg-chatroom-bg-tertiary/30 rounded-none px-5 py-3 text-chatroom-text-muted/80 [&>p]:mb-0 [&>p]:text-chatroom-text-muted/80">
      {children}
    </blockquote>
  ),
  code: ({ children, className }: CodeProps) => {
    const isFenced = typeof className === 'string' && className.includes('language-');
    if (isFenced) {
      return (
        <code className={[className, 'font-mono text-sm'].filter(Boolean).join(' ')}>
          {children}
        </code>
      );
    }
    return (
      <code className="relative rounded-none bg-chatroom-bg-tertiary px-1.5 py-0.5 font-mono text-sm text-chatroom-text-primary border border-chatroom-border/50">
        {children}
      </code>
    );
  },
  pre: ({ children }: ContentProps) => (
    <pre className="mb-6 mt-4 overflow-x-auto rounded-none border border-chatroom-border bg-chatroom-bg-tertiary p-4 text-sm">
      {children}
    </pre>
  ),
  a: ({ href, children }: AnchorProps) => (
    <a
      href={href}
      className="text-chatroom-accent hover:text-chatroom-accent/80 underline underline-offset-2 decoration-1 hover:decoration-2 transition-all"
    >
      {children}
    </a>
  ),
  hr: () => <hr className="my-8 border-0 border-t border-chatroom-border" />,
  table: ({ children }: ContentProps) => (
    <div className="my-6 overflow-x-auto rounded-none border border-chatroom-border">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }: ContentProps) => (
    <thead className="bg-chatroom-bg-tertiary/50">{children}</thead>
  ),
  tbody: ({ children }: ContentProps) => <tbody>{children}</tbody>,
  tr: ({ children }: ContentProps) => (
    <tr className="border-b border-chatroom-border last:border-b-0">{children}</tr>
  ),
  th: ({ children }: ContentProps) => (
    <th className="px-4 py-3 text-left font-semibold text-chatroom-text-primary bg-chatroom-bg-tertiary/30 border-r border-chatroom-border last:border-r-0">
      {children}
    </th>
  ),
  td: ({ children }: ContentProps) => (
    <td className="px-4 py-3 text-chatroom-text-primary border-r border-chatroom-border last:border-r-0">
      {children}
    </td>
  ),
  strong: ({ children }: ContentProps) => (
    <strong className="font-semibold text-chatroom-text-primary">{children}</strong>
  ),
  em: ({ children }: ContentProps) => (
    <em className="italic text-chatroom-text-primary">{children}</em>
  ),
};
