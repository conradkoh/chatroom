'use client';

import Markdown from 'react-markdown';

import { chatroomRemarkPlugins } from '../chatroomRemarkPlugins';
import { baseMarkdownComponents } from '../markdown-utils';
import { DOCUMENT_VIEWER_PROSE_CLASSES } from './documentStyles';

/**
 * Canonical template text, rendered read-only.
 *
 * `baseMarkdownComponents` is the plain renderer: fences stay text (the grounding and plan
 * skeletons contain ```mermaid / ```markdown fences that must not execute) and fenced
 * blocks carry no Copy control. `fullMarkdownComponents` does both, so it must not be used
 * here. Literal `<placeholders>` survive because react-markdown converts raw HTML nodes to
 * text.
 */
export function DocumentTemplateBody({ text }: { text: string }) {
  return (
    <div data-testid="document-template-markdown" className={DOCUMENT_VIEWER_PROSE_CLASSES}>
      <Markdown remarkPlugins={chatroomRemarkPlugins} components={baseMarkdownComponents}>
        {text}
      </Markdown>
    </div>
  );
}
