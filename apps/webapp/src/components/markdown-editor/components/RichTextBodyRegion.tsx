'use client';

import { createContext, useContext } from 'react';
import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react';

import { handleRichTextRegionKeyDown } from '../richTextInteraction';

import { cn } from '@/lib/utils';

export const RICH_TEXT_BODY_FOCUS_INSET =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent';

export const RICH_TEXT_BODY_FOCUS_OUTER =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent';

const InsideRichTextBodyRegionContext = createContext(false);

/** Suppresses nested body focus stops inside an outer focusable body region. */
export function RichTextBodyFocusScope({ children }: { children: ReactNode }) {
  return (
    <InsideRichTextBodyRegionContext.Provider value={true}>
      {children}
    </InsideRichTextBodyRegionContext.Provider>
  );
}

export interface RichTextBodyRegionProps extends HTMLAttributes<HTMLDivElement> {
  /** Non-empty accessible name. Never derive this from body text. */
  label: string;
  /** `region` for read-only bodies; `button` for click-to-edit wrappers. */
  role?: 'region' | 'button';
  /** true for padded bodies; false for unpadded wrappers. */
  inset?: boolean;
  as?: 'div' | 'article';
  children: ReactNode;
}

export function RichTextBodyRegion({
  label,
  role = 'region',
  inset = true,
  as: Tag = 'div',
  className,
  children,
  onKeyDown,
  ...props
}: RichTextBodyRegionProps) {
  const nested = useContext(InsideRichTextBodyRegionContext);
  if (nested) {
    return (
      <Tag className={className} onKeyDown={onKeyDown} {...props}>
        {children}
      </Tag>
    );
  }
  return (
    <InsideRichTextBodyRegionContext.Provider value={true}>
      <Tag
        {...props}
        data-rich-text-body=""
        role={role}
        aria-label={label}
        tabIndex={0}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          handleRichTextRegionKeyDown(event);
          onKeyDown?.(event);
        }}
        className={cn(inset ? RICH_TEXT_BODY_FOCUS_INSET : RICH_TEXT_BODY_FOCUS_OUTER, className)}
      >
        {children}
      </Tag>
    </InsideRichTextBodyRegionContext.Provider>
  );
}
