'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { markdownComponents } from './markdown-components';
import { RichTextBodyRegion } from './RichTextBodyRegion';
import type { MarkdownViewerProps } from '../types';

import { cn } from '@/lib/utils';

export function MarkdownViewer({ markdown, className, focusable = true }: MarkdownViewerProps) {
  const content = (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {markdown}
    </ReactMarkdown>
  );
  const articleClass = cn('mdx-content w-full', className);
  if (!focusable) {
    return <article className={articleClass}>{content}</article>;
  }
  return (
    <RichTextBodyRegion
      as="article"
      label="Markdown content"
      inset={false}
      className={articleClass}
    >
      {content}
    </RichTextBodyRegion>
  );
}
