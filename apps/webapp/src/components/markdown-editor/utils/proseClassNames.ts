/**
 * Generic typography preset for standalone MarkdownEditor usage.
 *
 * Mirrors `markdownComponents` (components/markdown-components.tsx), the read-only viewer map: the
 * same sizes, gaps, colours and rules. Sizes and gaps are rem or theme tokens, so a host that sets a
 * body font size (for example Notebook's `.ProseMirror` at a different size) does not scale margins
 * or headings. Inline code stays at 0.875em, as in the viewer.
 * `prose` supplies the base element styling; the arbitrary `[&_…]` utilities override it.
 */
export const defaultMarkdownEditorProseClassNames = [
  // Theme foreground on the prose root, so paragraphs, lists and quotes inherit it, not prose's grey.
  'prose dark:prose-invert max-w-none text-chatroom-text-primary',
  // First block never carries a top margin.
  '[&_.ProseMirror>:first-child]:mt-0',
  // Paragraphs: 16px block gap; paragraphs inside a loose list item keep 8px between themselves.
  '[&_p]:mt-0 [&_p]:mb-4 [&_li>p]:my-0 [&_li>p+p]:mt-2',
  // Lists: 24px indent, 4px item gap, nested lists hug their parent item.
  '[&_ul]:mt-0 [&_ul]:mb-4 [&_ul]:pl-6 [&_ol]:mt-0 [&_ol]:mb-4 [&_ol]:pl-6',
  '[&_li]:my-0 [&_li]:pl-0 [&_li+li]:mt-1 [&_li>ul]:mt-1 [&_li>ul]:mb-0 [&_li>ol]:mt-1 [&_li>ol]:mb-0',
  '[&_li::marker]:text-chatroom-text-primary',
  // Headings: the same token utilities as the viewer (they shrink under 640px via globals.css).
  '[&_h1]:mt-0 [&_h1]:mb-4 [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-chatroom-text-primary',
  '[&_h2]:mt-8 [&_h2]:mb-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-chatroom-text-primary',
  '[&_h3]:mt-6 [&_h3]:mb-3 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:tracking-tight [&_h3]:text-chatroom-text-primary',
  '[&_h4]:mt-5 [&_h4]:mb-3 [&_h4]:text-lg [&_h4]:font-semibold [&_h4]:tracking-tight [&_h4]:text-chatroom-text-primary',
  '[&_h5]:mt-4 [&_h5]:mb-2 [&_h5]:text-base [&_h5]:font-semibold [&_h5]:tracking-tight [&_h5]:text-chatroom-text-primary',
  '[&_h6]:mt-4 [&_h6]:mb-2 [&_h6]:text-sm [&_h6]:font-semibold [&_h6]:tracking-tight [&_h6]:text-chatroom-text-primary',
  // Inline emphasis and links use the viewer's theme colours and link weight, not prose's.
  '[&_strong]:text-chatroom-text-primary',
  '[&_a]:font-normal [&_a]:text-chatroom-accent [&_a]:underline [&_a]:underline-offset-2 [&_a]:decoration-1',
  // Horizontal rule: the viewer's 32px rhythm and border token, not prose's 3em margins.
  '[&_hr]:my-8 [&_hr]:border-chatroom-border',
  // Blockquote: a 3px border bar with normal-colour body text, upright, no quote marks.
  '[&_blockquote]:my-4 [&_blockquote]:border-l-[3px] [&_blockquote]:border-chatroom-border [&_blockquote]:py-0.5 [&_blockquote]:pl-4 [&_blockquote]:font-normal [&_blockquote]:not-italic [&_blockquote]:text-chatroom-text-primary [&_blockquote_p]:mb-0 [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none',
  // Inline code: a tertiary-surface chip at 0.875em with no backticks.
  '[&_:not(pre)>code]:rounded-none [&_:not(pre)>code]:border [&_:not(pre)>code]:border-chatroom-border/50 [&_:not(pre)>code]:bg-chatroom-bg-tertiary [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.875em] [&_:not(pre)>code]:font-normal [&_:not(pre)>code]:text-chatroom-text-primary [&_code]:before:content-none [&_code]:after:content-none',
  // Fenced code: 14px/22px on the tertiary surface, bordered, horizontal scroll. Covers fences with no language too.
  '[&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-none [&_pre]:border [&_pre]:border-chatroom-border [&_pre]:bg-chatroom-bg-tertiary [&_pre]:p-4 [&_pre]:text-[0.875rem]/[1.375rem] [&_pre]:text-chatroom-text-primary',
  // Empty editor: TipTap's Placeholder extension marks the block that holds the caret with
  // `is-editor-empty` and `data-placeholder`. Paint that prompt as muted, non-interactive text.
  // Tag-agnostic on purpose: the empty block is not always a <p> (see the brief's Key Knowledge).
  '[&_.ProseMirror_.is-editor-empty:first-child::before]:pointer-events-none [&_.ProseMirror_.is-editor-empty:first-child::before]:float-left [&_.ProseMirror_.is-editor-empty:first-child::before]:h-0 [&_.ProseMirror_.is-editor-empty:first-child::before]:text-chatroom-text-muted [&_.ProseMirror_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]',
].join(' ');
