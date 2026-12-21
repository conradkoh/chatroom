'use client';

import type { HTMLAttributes, ReactNode } from 'react';

import { detailModalMarkdownProseClassNames } from './detailModalMarkdownStyles';
import type { RichTextBodyLabel } from '../../utils/richTextBodyLabels';

import { RICH_TEXT_BODY_FOCUS_INSET } from '@/components/markdown-editor/components/RichTextBodyRegion';
import { handleRichTextRegionKeyDown } from '@/components/markdown-editor/richTextInteraction';
import { cn } from '@/lib/utils';

export interface DetailModalMarkdownSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  /** Exact accessible name for read-only view mode. */
  bodyLabel: RichTextBodyLabel;
  /** Exact accessible name for click-to-edit view mode. */
  editLabel?: RichTextBodyLabel;
  /** True when a click or Enter/Space enters edit mode. */
  interactive?: boolean;
  proseClassName?: string;
  children?: ReactNode;
}

/** Shared scroll + prose shell for task/backlog detail modal markdown view mode. */
export function DetailModalMarkdownSurface({
  children,
  className,
  interactive = false,
  bodyLabel,
  editLabel,
  proseClassName = detailModalMarkdownProseClassNames,
  onKeyDown,
  ...props
}: DetailModalMarkdownSurfaceProps) {
  return (
    <div
      {...props}
      role={interactive ? 'button' : 'region'}
      aria-label={interactive ? (editLabel ?? bodyLabel) : bodyLabel}
      tabIndex={0}
      onKeyDown={(event) => {
        handleRichTextRegionKeyDown(event);
        onKeyDown?.(event);
      }}
      className={cn(
        'h-full overflow-y-auto overflow-x-hidden p-4 min-w-0',
        RICH_TEXT_BODY_FOCUS_INSET,
        proseClassName,
        interactive && 'cursor-pointer',
        className
      )}
    >
      {children}
    </div>
  );
}
