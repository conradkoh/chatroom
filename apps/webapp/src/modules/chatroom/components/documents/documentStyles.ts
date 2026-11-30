import { markdownSurfaceModalProseClassNames } from '../markdown-surface';

export const DOCUMENT_VERSION_CHIP =
  'inline-flex shrink-0 items-center border border-chatroom-border bg-chatroom-bg-tertiary px-1 py-0.5 ' +
  'font-mono text-[10px] font-bold tabular-nums leading-4 text-chatroom-text-secondary';

export const DOCUMENT_META_LABEL =
  'shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted';

export const DOCUMENT_CITATION =
  'min-w-0 select-all break-all font-mono text-[10px] leading-4 text-chatroom-text-secondary';

export const DOCUMENT_RETRY_CONTROL =
  'shrink-0 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-chatroom-accent ' +
  'transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent';

export const DOCUMENT_NOTICE_ACTION =
  'shrink-0 px-1.5 py-1 text-[10px] font-bold uppercase tracking-wider text-chatroom-accent ' +
  'hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 ' +
  'focus-visible:ring-inset focus-visible:ring-chatroom-accent';

export const DOCUMENT_VIEWER_PROSE_CLASSES =
  `${markdownSurfaceModalProseClassNames} ` +
  'prose-table:block prose-table:w-fit prose-table:max-w-full prose-table:overflow-x-auto';

export const DOCUMENT_BODY_REGION =
  'min-w-0 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 ' +
  'focus-visible:ring-inset focus-visible:ring-chatroom-accent';
