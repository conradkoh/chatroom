import { markdownSurfaceModalProseClassNames } from '../markdown-surface';

import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export const DOCUMENT_VERSION_CHIP =
  'inline-flex shrink-0 items-center border border-chatroom-border bg-chatroom-bg-tertiary px-1 py-0.5 ' +
  'font-mono text-[10px] font-bold tabular-nums leading-4 text-chatroom-text-secondary';

export const DOCUMENT_META_LABEL = `shrink-0 ${chatroomLabelClassName} text-chatroom-text-muted`;

export const DOCUMENT_CITATION =
  'min-w-0 select-all break-all font-mono text-[10px] leading-4 text-chatroom-text-secondary';

/** Chip label: one 16px line, truncates before the version chip, never wraps. */
export const DOCUMENT_CHIP_LABEL =
  'min-w-0 max-w-[140px] truncate text-[10px] leading-4 text-chatroom-text-secondary ' +
  'transition-colors group-hover:text-chatroom-text-primary sm:max-w-[220px]';

export const DOCUMENT_RETRY_CONTROL =
  `shrink-0 px-2 py-1 ${chatroomLabelClassName} text-chatroom-accent ` +
  'transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent';

export const DOCUMENT_NOTICE_ACTION =
  `shrink-0 px-1.5 py-1 ${chatroomLabelClassName} text-chatroom-accent ` +
  'hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 ' +
  'focus-visible:ring-inset focus-visible:ring-chatroom-accent';

export const DOCUMENT_VIEWER_PROSE_CLASSES =
  `${markdownSurfaceModalProseClassNames} ` +
  'prose-table:block prose-table:w-fit prose-table:max-w-full prose-table:overflow-x-auto';

export const DOCUMENT_BODY_REGION =
  'min-w-0 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 ' +
  'focus-visible:ring-inset focus-visible:ring-chatroom-accent';

/** Sticky strip that holds the view tabs and the existing meta row. */
export const DOCUMENT_VIEW_STRIP =
  'sticky top-0 z-10 border-b border-chatroom-border bg-chatroom-bg-tertiary';

/**
 * The two view tabs: chatroom tokens over the Base UI primitive's shadcn defaults.
 *
 * The `dark:` and `group-data-[variant=default]/…` overrides are deliberate: twMerge only
 * drops a default class when the override shares its modifier set, so without them the
 * primitive's `dark:text-muted-foreground`, `dark:data-active:border-input` and
 * `group-data-[variant=default]/tabs-list:data-active:shadow-sm` would win in dark mode.
 */
export const DOCUMENT_VIEW_TAB =
  'relative -mb-px h-8 flex-1 shrink-0 rounded-none border-0 border-b-2 border-transparent ' +
  `bg-transparent px-3 ${chatroomLabelClassName} text-chatroom-text-muted ` +
  'transition-colors hover:text-chatroom-text-primary ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent ' +
  'data-active:border-chatroom-accent data-active:bg-transparent data-active:text-chatroom-text-primary ' +
  'data-active:shadow-none group-data-[variant=default]/tabs-list:data-active:shadow-none ' +
  'dark:text-chatroom-text-muted dark:hover:text-chatroom-text-primary ' +
  'dark:data-active:border-chatroom-accent dark:data-active:bg-transparent ' +
  'dark:data-active:text-chatroom-text-primary sm:flex-none';

/** Provenance block above the template text. */
export const DOCUMENT_TEMPLATE_PROVENANCE = 'mb-3 border-b border-chatroom-border pb-3';
