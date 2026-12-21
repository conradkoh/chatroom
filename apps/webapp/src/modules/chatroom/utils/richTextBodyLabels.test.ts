import { describe, expect, it } from 'vitest';

import { RICH_TEXT_BODY_LABELS } from './richTextBodyLabels';

describe('RICH_TEXT_BODY_LABELS', () => {
  it('pins the exact accessible name for every rich-text body surface', () => {
    expect(RICH_TEXT_BODY_LABELS).toEqual({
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
    });
  });
});
