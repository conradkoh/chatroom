'use client';

import Markdown from 'react-markdown';

import { chatroomRemarkPlugins } from '../chatroomRemarkPlugins';
import { markdownSurfaceFencedCodePreClassNames } from '../markdown-surface';
import { fullMarkdownComponents } from '../markdown-utils';
import { DOCUMENT_VIEWER_PROSE_CLASSES } from './documentStyles';
import { flattenLeadingHeading } from './documentTitleMarkdown';

export function DocumentBody({ content, mimeType }: { content: string; mimeType: string }) {
  if (content.trim() === '') {
    return <p className="text-xs italic text-chatroom-text-muted">This document has no content.</p>;
  }
  if (mimeType !== 'text/markdown') {
    return (
      <div className="min-w-0 space-y-2">
        <p className="text-[10px] text-chatroom-text-muted">
          Preview unavailable for {mimeType}. Showing the stored text.
        </p>
        <pre data-testid="document-raw-content" className={markdownSurfaceFencedCodePreClassNames}>
          {content}
        </pre>
      </div>
    );
  }
  return (
    <div data-testid="document-markdown" className={DOCUMENT_VIEWER_PROSE_CLASSES}>
      <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
        {/* Only the leading H1 loses its inline markup; every other byte is rendered as stored. */}
        {flattenLeadingHeading(content)}
      </Markdown>
    </div>
  );
}
