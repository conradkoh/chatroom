'use client';

import { memo, useDeferredValue, useMemo } from 'react';
import Markdown from 'react-markdown';

import { chatroomRemarkPlugins } from '../../components/chatroomRemarkPlugins';
import {
  fullMarkdownComponents,
  MarkdownWorkspaceLinkScope,
  markdownLinkClassNames,
  proseClassNames,
  workspaceFileLinkButtonClassNames,
} from '../../components/markdown-utils';
import { useWorkspaceFileLink } from '../../context/WorkspaceFileLinkContext';
import { resolveFileLocationFromBase, serializeFileLocationHref } from '../utils/fileLocation';
import { isWorkspaceFileLink } from '../utils/workspaceFileLink';

import {
  handleAnchorSelectionClickGuard,
  handleRichTextContextMenu,
  shouldBlockRichTextLinkActivation,
} from '@/components/markdown-editor/richTextInteraction';

interface MarkdownRendererProps {
  content: string;
  className?: string;
}

function BaseAwareMarkdownLink({
  href,
  children,
  baseFilePath,
}: {
  href?: string;
  children?: React.ReactNode;
  baseFilePath: string;
}) {
  const { onOpenFile } = useWorkspaceFileLink();
  if (!href || !isWorkspaceFileLink(href)) {
    // A native link drag suppresses text selection. Keep drag-selection working.
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        draggable={false}
        className={markdownLinkClassNames}
        data-rich-text-link="anchor"
        onContextMenu={handleRichTextContextMenu}
        onClick={handleAnchorSelectionClickGuard}
      >
        {children}
      </a>
    );
  }
  if (!onOpenFile) {
    return <span>{children}</span>;
  }
  const location = resolveFileLocationFromBase(baseFilePath, href);
  const linkTarget = location ? serializeFileLocationHref(location) : undefined;
  return (
    <MarkdownWorkspaceLinkScope>
      <button
        type="button"
        className={workspaceFileLinkButtonClassNames}
        data-rich-text-link="workspace"
        data-rich-text-link-target={linkTarget}
        onContextMenu={handleRichTextContextMenu}
        onClick={(event) => {
          if (event.button !== 0) return;
          if (shouldBlockRichTextLinkActivation(event)) return;
          if (location) onOpenFile(location);
        }}
      >
        {children}
      </button>
    </MarkdownWorkspaceLinkScope>
  );
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className,
}: MarkdownRendererProps) {
  const deferredContent = useDeferredValue(content);
  const { baseFilePath } = useWorkspaceFileLink();
  const components = useMemo(() => {
    if (!baseFilePath) return fullMarkdownComponents;
    return {
      ...fullMarkdownComponents,
      a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
        <BaseAwareMarkdownLink href={href} baseFilePath={baseFilePath}>
          {children}
        </BaseAwareMarkdownLink>
      ),
    };
  }, [baseFilePath]);

  const markdownBody = useMemo(
    () => (
      <Markdown remarkPlugins={chatroomRemarkPlugins} components={components}>
        {deferredContent}
      </Markdown>
    ),
    [components, deferredContent]
  );

  return <div className={className ?? proseClassNames}>{markdownBody}</div>;
});
