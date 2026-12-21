/**
 * Exact accessible names for read-only rich-text body regions.
 *
 * The label contract in the rich-text copy UX design pins these strings. Every
 * rich-text body and click-to-edit wrapper labels itself from this map so the
 * exact wording cannot drift between surfaces.
 */
export const RICH_TEXT_BODY_LABELS = {
  document: 'Document content',
  documentTemplate: 'Document template',
  message: 'Message content',
  handoff: 'Handoff content',
  plan: 'Plan content',
  grounding: 'Grounding content',
  task: 'Task content',
  editTask: 'Edit task content',
  backlog: 'Backlog item content',
  editBacklog: 'Edit backlog item content',
  queuedMessage: 'Queued message content',
  editQueuedMessage: 'Edit queued message content',
  attachment: 'Attachment content',
  editAttachment: 'Edit attachment content',
  filePreview: 'File preview content',
  markdownPreview: 'Markdown preview content',
  reviewItem: 'Review item content',
  markdownViewer: 'Markdown content',
  editMarkdown: 'Edit markdown',
  fallback: 'Content',
} as const;

/** Union of every exact accessible name allowed on a rich-text body region. */
export type RichTextBodyLabel = (typeof RICH_TEXT_BODY_LABELS)[keyof typeof RICH_TEXT_BODY_LABELS];
