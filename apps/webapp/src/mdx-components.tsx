import type { MDXComponents } from 'mdx/types';
import type { ReactNode } from 'react';

/**
 * Props for heading components.
 */
interface HeadingProps {
  children: ReactNode;
}

/**
 * Props for paragraph and list components.
 */
interface ContentProps {
  children: ReactNode;
}

/**
 * Props for anchor components.
 */
interface AnchorProps {
  href?: string;
  children: ReactNode;
}

/**
 * Props for code components (inline and fenced blocks)
 */
interface CodeProps {
  children: ReactNode;
  className?: string;
}

/**
 * Provides GitHub-style MDX components with clean, modern styling and semantic colors.
 * Follows GitHub's markdown rendering conventions for consistent, professional appearance.
 */
export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    // Headings with GitHub-style hierarchy and spacing
    h1: ({ children }: HeadingProps) => (
      <h1 className="scroll-m-20 text-3xl font-semibold tracking-tight text-chatroom-text-primary mb-4 mt-0">
        {children}
      </h1>
    ),
    h2: ({ children }: HeadingProps) => (
      <h2 className="scroll-m-20 text-2xl font-semibold tracking-tight text-chatroom-text-primary mb-4 mt-8 first:mt-0">
        {children}
      </h2>
    ),
    h3: ({ children }: HeadingProps) => (
      <h3 className="scroll-m-20 text-xl font-semibold tracking-tight text-chatroom-text-primary mb-3 mt-6 first:mt-0">
        {children}
      </h3>
    ),
    h4: ({ children }: HeadingProps) => (
      <h4 className="scroll-m-20 text-lg font-semibold tracking-tight text-chatroom-text-primary mb-3 mt-5 first:mt-0">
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
    // Clean paragraph styling with GitHub-like spacing
    p: ({ children }: ContentProps) => (
      <p className="leading-7 text-chatroom-text-primary mb-4">{children}</p>
    ),
    // GitHub-style lists with proper spacing
    ul: ({ children }: ContentProps) => (
      <ul className="list-disc pl-6 mb-4 mt-0 space-y-1 text-chatroom-text-primary">{children}</ul>
    ),
    ol: ({ children }: ContentProps) => (
      <ol className="list-decimal pl-6 mb-4 mt-0 space-y-1 text-chatroom-text-primary">
        {children}
      </ol>
    ),
    li: ({ children }: ContentProps) => (
      <li className="text-chatroom-text-primary leading-7 [&>p]:my-0 [&>p+p]:mt-2 [&>ul]:mt-1 [&>ul]:mb-0 [&>ol]:mt-1 [&>ol]:mb-0">
        {children}
      </li>
    ),
    // Blockquote: a 3px bar with normal-colour text
    blockquote: ({ children }: ContentProps) => (
      <blockquote className="border-l-[3px] border-chatroom-border my-4 py-0.5 pl-4 text-chatroom-text-primary [&>p]:mb-0">
        {children}
      </blockquote>
    ),
    // Code styling: differentiate inline vs fenced blocks via className (language-*)
    code: ({ children, className }: CodeProps) => {
      const isFenced = typeof className === 'string' && className.includes('language-');
      if (isFenced) {
        // Let the parent <pre> own the background; keep code transparent
        return (
          <code className={[className, 'font-mono [font-size:inherit]'].filter(Boolean).join(' ')}>
            {children}
          </code>
        );
      }
      return (
        <code className="relative rounded-none bg-chatroom-bg-tertiary px-1.5 py-0.5 font-mono text-[0.875em] text-chatroom-text-primary border border-chatroom-border/50">
          {children}
        </code>
      );
    },
    // Improved code blocks with matching background
    pre: ({ children }: ContentProps) => (
      <pre className="my-4 overflow-x-auto rounded-none border border-chatroom-border bg-chatroom-bg-tertiary p-4 text-[0.875rem]/[1.375rem] [&_code]:rounded-none [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0 [&_code]:[font-size:inherit]">
        {children}
      </pre>
    ),
    // GitHub-style links with subtle hover effect
    a: ({ href, children }: AnchorProps) => (
      <a
        href={href}
        className="text-chatroom-accent hover:text-chatroom-accent/80 underline underline-offset-2 decoration-1 hover:decoration-2 transition-all"
      >
        {children}
      </a>
    ),
    // Horizontal rule with GitHub styling
    hr: () => <hr className="my-8 border-0 border-t border-chatroom-border" />,
    // Table styling (GitHub-style) - Fixed rendering
    table: ({ children }: ContentProps) => (
      <div className="my-4 overflow-x-auto rounded-none border border-chatroom-border">
        <table className="w-full border-collapse text-[0.875rem]">{children}</table>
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
    // Strong and emphasis with subtle styling
    strong: ({ children }: ContentProps) => (
      <strong className="font-semibold text-chatroom-text-primary">{children}</strong>
    ),
    em: ({ children }: ContentProps) => (
      <em className="italic text-chatroom-text-primary">{children}</em>
    ),
    ...components,
  };
}
