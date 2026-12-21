import { fireEvent, render, screen } from '@testing-library/react';
import Markdown from 'react-markdown';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { chatroomRemarkPlugins } from './chatroomRemarkPlugins';
import {
  backlogProseClassNames,
  backlogReviewMarkdownComponents,
  detailModalRichTextEditorProseClassNames,
  fullMarkdownComponents,
  markdownLinkClassNames,
  modalMarkdownComponents,
  detailModalMarkdownProseClassNames,
  messageFeedProseClassNames,
  workspaceFileLinkButtonClassNames,
} from './markdown-utils';
import { WorkspaceFileLinkProvider } from '../context/WorkspaceFileLinkContext';
import { MarkdownRenderer } from '../workspace/file-renderers/MarkdownRenderer';

describe('backlog prose heading case', () => {
  it('does not force uppercase on markdown headings', () => {
    expect(backlogProseClassNames).not.toContain('uppercase');
    expect(backlogProseClassNames).not.toContain('tracking-wider');
    expect(detailModalRichTextEditorProseClassNames).not.toContain('uppercase');
  });
});

describe('markdown inline code selection', () => {
  it('disables typography pseudo-element backticks on prose containers', () => {
    expect(messageFeedProseClassNames).toContain('prose-code:before:content-none');
    expect(messageFeedProseClassNames).toContain('prose-code:after:content-none');
  });

  it('renders inline code without decorative before/after pseudo-elements', () => {
    render(<Markdown components={fullMarkdownComponents}>{'`chatroom context read`'}</Markdown>);

    const code = screen.getByText('chatroom context read');
    expect(code.tagName).toBe('CODE');
    expect(code.className).toContain('before:content-none');
    expect(code.className).toContain('after:content-none');
  });
});

describe('markdown workspace links', () => {
  it('does not nest workspace link buttons when link label is inline code', () => {
    render(
      <WorkspaceFileLinkProvider onOpenFile={() => {}}>
        <Markdown components={fullMarkdownComponents}>
          {'[`docs/memory.md`](../../docs/memory.md)'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button')).toHaveTextContent('docs/memory.md');
  });

  it('renders a workspace path button that can break inside a long path', () => {
    const longPath =
      'apps/webapp/src/modules/chatroom/lib/messageExport/buildMessageMarkdownDownload.ts';
    render(
      <WorkspaceFileLinkProvider onOpenFile={() => {}}>
        <Markdown components={fullMarkdownComponents}>{`\`${longPath}\``}</Markdown>
      </WorkspaceFileLinkProvider>
    );

    const button = screen.getByRole('button');
    // `overflow-wrap: anywhere` collapses the inline-block's min-content width so a long path can
    // wrap; `.break-words` is emitted later in `@layer utilities` and would silently win, so the
    // two must never appear in the same class list.
    expect(button.className).toContain('[overflow-wrap:anywhere]');
    expect(button.className).not.toContain('break-words');
    // A wrap inserts no characters: the DOM text is the exact stored path.
    expect(button.textContent).toBe(longPath);
  });

  it('R1-S1 Shared markdown maps render an external anchor as a read-only link', () => {
    render(
      <Markdown components={modalMarkdownComponents}>
        {'[spec](https://example.com/spec.html)'}
      </Markdown>
    );
    const link = screen.getByRole('link', { name: 'spec' });
    expect(link).toHaveAttribute('href', 'https://example.com/spec.html');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.className).toContain('select-text');
  });

  it('R1-S2 A workspace href renders a workspace link button', () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown components={fullMarkdownComponents}>{'[the runbook](docs/guide.md)'}</Markdown>
      </WorkspaceFileLinkProvider>
    );
    const button = screen.getByRole('button', { name: 'the runbook' });
    fireEvent.click(button);
    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'docs/guide.md' });
  });

  it('R1-S3 An inline-code workspace path renders a workspace link button', () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown components={fullMarkdownComponents}>
          {'Check `apps/webapp/src/foo.ts:99`'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );
    const button = screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:99' });
    fireEvent.click(button);
    expect(onOpenFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
      startLine: 99,
      endLine: 99,
    });
  });

  it('R7-S4 A focused link shows the 2px outer accent ring and an underline', () => {
    render(
      <WorkspaceFileLinkProvider onOpenFile={() => {}}>
        <Markdown components={fullMarkdownComponents}>
          {'[spec](https://example.com/spec.html) and `apps/webapp/src/foo.ts`'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );
    const link = screen.getByRole('link', { name: 'spec' });
    const button = screen.getByRole('button', { name: 'apps/webapp/src/foo.ts' });
    for (const className of [link.className, button.className]) {
      expect(className).toContain('select-text');
      expect(className).toContain('focus-visible:outline-none');
      expect(className).toContain('focus-visible:ring-2');
      expect(className).toContain('focus-visible:ring-chatroom-accent');
      expect(className).toContain('focus-visible:underline');
      expect(className).toContain('focus-visible:decoration-2');
      expect(className).toContain('focus-visible:underline-offset-2');
    }
    expect(markdownLinkClassNames).toContain('select-text');
    expect(markdownLinkClassNames).toContain('focus-visible:ring-2');
    expect(markdownLinkClassNames).toContain('focus-visible:ring-chatroom-accent');
    expect(markdownLinkClassNames).toContain('focus-visible:underline');
    expect(markdownLinkClassNames).toContain('focus-visible:decoration-2');
    expect(workspaceFileLinkButtonClassNames).toContain('[overflow-wrap:anywhere]');
    expect(workspaceFileLinkButtonClassNames).toContain('select-text');
    expect(workspaceFileLinkButtonClassNames).not.toContain('break-words');
  });

  it('R10-S1 Long workspace paths keep the overflow-wrap anywhere contract', () => {
    expect(workspaceFileLinkButtonClassNames).toContain('[overflow-wrap:anywhere]');
    expect(workspaceFileLinkButtonClassNames).toContain('select-text');
    expect(workspaceFileLinkButtonClassNames).not.toContain('break-words');
  });

  it('R10-S3 External anchors keep the new-tab attributes', () => {
    render(
      <Markdown components={fullMarkdownComponents}>{'[spec](https://example.com)'}</Markdown>
    );
    const link = screen.getByRole('link', { name: 'spec' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('R10-S4 Plain-text review markdown keeps links and inline code non-clickable', () => {
    render(
      <Markdown components={backlogReviewMarkdownComponents}>
        {'See [docs](https://example.com) and `apps/webapp/src/foo.ts`'}
      </Markdown>
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('docs').tagName).toBe('SPAN');
    expect(screen.getByText('apps/webapp/src/foo.ts').tagName).toBe('CODE');
  });

  it('R10-S5 The fenced code Copy button still copies the whole code block', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(
      <Markdown components={modalMarkdownComponents}>{'```txt\nline one\nline two\n```'}</Markdown>
    );
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    expect(writeText).toHaveBeenCalled();
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain('line one');
    expect(copied).toContain('line two');
  });

  it('R10-S6 Empty paragraph spacers still render', () => {
    const markdown = 'Before\n\n&nbsp;\n\nAfter';
    const { container } = render(
      <Markdown components={modalMarkdownComponents}>{markdown}</Markdown>
    );
    expect(container.querySelectorAll('p[aria-hidden="true"]')).toHaveLength(1);
    expect(screen.getByText('Before')).toBeInTheDocument();
    expect(screen.getByText('After')).toBeInTheDocument();
  });

  beforeEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it('does not nest buttons in explorer markdown preview with relative links', () => {
    render(
      <WorkspaceFileLinkProvider onOpenFile={() => {}} baseFilePath="apps/adtech/README.md">
        <MarkdownRenderer content={'[`docs/memory.md`](../../docs/memory.md)'} />
      </WorkspaceFileLinkProvider>
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});

describe('backlog modal markdown prose SSOT', () => {
  it('does not duplicate wrap modifier blocks in surface prose classes', () => {
    const signature = 'prose-pre:overflow-x-hidden';
    const first = detailModalMarkdownProseClassNames.indexOf(signature);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBe(detailModalMarkdownProseClassNames.lastIndexOf(signature));
  });

  it('uses secondary background and thick borders for fenced code', () => {
    expect(detailModalMarkdownProseClassNames).toContain('prose-pre:bg-chatroom-bg-secondary');
    expect(detailModalMarkdownProseClassNames).toContain('prose-pre:border-2');
  });
});

describe('modal markdown spacing', () => {
  it('renders nbsp spacer paragraphs around code blocks in modal preview', () => {
    const markdown = 'This is some content!\n\n&nbsp;\n\n```txt\nasdasd\nasdsad\n```\n\n&nbsp;\n';
    const { container } = render(
      <Markdown remarkPlugins={chatroomRemarkPlugins} components={modalMarkdownComponents}>
        {markdown}
      </Markdown>
    );

    expect(container.querySelectorAll('p.min-h-\\[1\\.5em\\][aria-hidden="true"]')).toHaveLength(2);
    expect(screen.getByText('This is some content!')).toBeInTheDocument();
  });
});

describe('MarkdownRenderer relative workspace link copy and activation', () => {
  it('resolves the workspace copy target against the base file path', () => {
    render(
      <WorkspaceFileLinkProvider onOpenFile={() => {}} baseFilePath="apps/adtech/README.md">
        <MarkdownRenderer content={'[the guide](../../docs/guide.md#L10)'} />
      </WorkspaceFileLinkProvider>
    );

    const button = screen.getByRole('button', { name: 'the guide' });
    expect(button).toHaveAttribute('data-rich-text-link-target', 'docs/guide.md#L10');
  });

  it('does not activate a resolved workspace link while a selection exists inside it', () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile} baseFilePath="apps/adtech/README.md">
        <MarkdownRenderer content={'[the guide](../../docs/guide.md)'} />
      </WorkspaceFileLinkProvider>
    );

    const button = screen.getByRole('button', { name: 'the guide' });
    const range = document.createRange();
    range.selectNodeContents(button);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.click(button);

    expect(onOpenFile).not.toHaveBeenCalled();
    selection?.removeAllRanges();
  });

  it('R6-S11 Keyboard activation of a link after a plain-text drag selection in the same block activates the link', async () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile} baseFilePath="apps/adtech/README.md">
        <MarkdownRenderer content={'Prefix text [the guide](../../docs/guide.md) tail'} />
      </WorkspaceFileLinkProvider>
    );

    const button = screen.getByRole('button', { name: 'the guide' });
    const paragraph = button.closest('p')!;
    const leadText = paragraph.firstChild as Text;
    expect(leadText.textContent).toBe('Prefix text ');

    fireEvent.mouseDown(paragraph, { button: 0, clientX: 0, clientY: 0 });
    const range = document.createRange();
    range.setStart(leadText, 0);
    range.setEnd(leadText, 'Prefix'.length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.mouseMove(document, { clientX: 50, clientY: 0 });
    fireEvent.mouseUp(paragraph, { clientX: 50, clientY: 0 });
    await Promise.resolve();

    expect(fireEvent.click(button, { detail: 0 })).toBe(true);
    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'docs/guide.md' });
    selection?.removeAllRanges();
  });
});

describe('workspace file link navigation legacy contract', () => {
  it('R10-S2 Workspace link activation still calls onOpenFile with the parsed location', () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'See apps/webapp/src/foo.ts:42-48 for auth'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:42-48' }));

    expect(onOpenFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
      startLine: 42,
      endLine: 48,
    });
  });
});
