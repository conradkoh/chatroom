import { fireEvent, render, screen } from '@testing-library/react';
import Markdown from 'react-markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chatroomRemarkPlugins } from './chatroomRemarkPlugins';
import { fullMarkdownComponents } from './markdown-utils';
import { WorkspaceFileLinkProvider } from '../context/WorkspaceFileLinkContext';

import { RichTextBodyRegion } from '@/components/markdown-editor/components/RichTextBodyRegion';

function renderRichText(
  markdown: string,
  onOpenFile = vi.fn(),
  components = fullMarkdownComponents
) {
  const utils = render(
    <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
      <RichTextBodyRegion label="Message content" inset={false}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={components}>
          {markdown}
        </Markdown>
      </RichTextBodyRegion>
    </WorkspaceFileLinkProvider>
  );
  return { ...utils, onOpenFile };
}

function clearSelection() {
  window.getSelection()?.removeAllRanges();
}

function selectNodeText(node: Node, start = 0, end = (node.textContent ?? '').length) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return range;
}

function dispatchCopy() {
  const setData = vi.fn();
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { setData } });
  document.body.dispatchEvent(event);
  return { setData, event };
}

const writeText = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  clearSelection();
});

afterEach(() => {
  clearSelection();
});

describe('read-only rich text link targets', () => {
  it('R2-S1 Right-clicking an external anchor copies the complete destination URL', () => {
    renderRichText('[spec](https://example.com/docs/spec.html?x=1#top)');
    const link = screen.getByRole('link', { name: 'spec' });

    fireEvent.contextMenu(link);
    const { setData } = dispatchCopy();

    expect(setData).toHaveBeenCalledWith(
      'text/plain',
      'https://example.com/docs/spec.html?x=1#top'
    );
  });

  it('R2-S2 Right-clicking a workspace link copies the normalized path with its line range', () => {
    renderRichText('[the runbook](docs/guide.md#L10-L20)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    fireEvent.contextMenu(button);
    const { setData } = dispatchCopy();

    expect(setData).toHaveBeenCalledWith('text/plain', 'docs/guide.md#L10-L20');
  });

  it('R2-S3 Right-clicking an inline-code workspace path copies the full displayed path', () => {
    renderRichText('Check `apps/webapp/src/foo.ts:99` now');
    const button = screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:99' });

    fireEvent.contextMenu(button);
    const { setData } = dispatchCopy();

    expect(setData).toHaveBeenCalledWith('text/plain', 'apps/webapp/src/foo.ts:99');
  });

  it('R2-S4 Right-clicking an unresolvable workspace link copies the visible link text', () => {
    renderRichText('[broken note](docs)');
    const button = screen.getByRole('button', { name: 'broken note' });

    fireEvent.contextMenu(button);
    const { setData } = dispatchCopy();

    expect(setData).toHaveBeenCalledWith('text/plain', 'broken note');
  });

  it('R2-S5 Right-clicking a link does not open a tab, open a file, or change the view', () => {
    const { onOpenFile } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    const notPrevented = fireEvent.contextMenu(button);

    expect(notPrevented).toBe(true);
    expect(onOpenFile).not.toHaveBeenCalled();
  });
});

describe('read-only rich text right-click selection expansion', () => {
  it('R3-S1 Right-clicking a link with a collapsed selection selects every visible character of the link block', () => {
    renderRichText('[https://example.com/spec.html](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'https://example.com/spec.html' });

    fireEvent.contextMenu(link);

    expect(window.getSelection()?.toString()).toBe('https://example.com/spec.html');
  });

  it('R3-S2 Right-clicking a link whose label differs from its destination copies the destination target', () => {
    renderRichText('[the runbook](https://example.com/runbook.html)');
    const link = screen.getByRole('link', { name: 'the runbook' });

    fireEvent.contextMenu(link);
    expect(window.getSelection()?.toString()).toBe('the runbook');

    const { setData } = dispatchCopy();
    expect(setData).toHaveBeenCalledWith('text/plain', 'https://example.com/runbook.html');
  });

  it('R3-S3 The native browser context menu is kept on right-click', () => {
    renderRichText('[spec](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'spec' });

    expect(fireEvent.contextMenu(link)).toBe(true);
  });

  it('R3-S4 Cmd/Ctrl+C immediately after right-click copies the same complete target', () => {
    renderRichText('[the runbook](https://example.com/runbook.html)');
    const link = screen.getByRole('link', { name: 'the runbook' });

    fireEvent.contextMenu(link);
    const notPrevented = fireEvent.keyDown(link, { key: 'c', metaKey: true });

    expect(notPrevented).toBe(false);
    expect(writeText).toHaveBeenCalledWith('https://example.com/runbook.html');
  });
});

describe('read-only rich text right-click outside links', () => {
  it('R4-S1 Right-clicking plain text outside a link keeps the selection unchanged', () => {
    const { container } = renderRichText(
      'Plain text outside the link\n\n[target](https://example.com/spec.html)'
    );
    const plain = container.querySelector('p');
    expect(plain).toBeTruthy();
    const textNode = plain!.firstChild as Text;
    selectNodeText(textNode, 0, 5);
    const before = window.getSelection()?.toString();
    expect(before).toBe('Plain');

    fireEvent.contextMenu(plain!);

    expect(window.getSelection()?.toString()).toBe('Plain');
    const { setData } = dispatchCopy();
    expect(setData).not.toHaveBeenCalled();
  });

  it('R4-S2 Right-clicking a link with a cross-boundary selection keeps that exact selection', () => {
    const { container } = renderRichText('Lead [target](https://example.com/spec.html) tail');
    const link = screen.getByRole('link', { name: 'target' });
    const paragraph = container.querySelector('p')!;
    const childNodes = Array.from(paragraph.childNodes);
    const leadText = childNodes[0] as Text;
    const linkText = link.firstChild as Text;
    const range = document.createRange();
    range.setStart(leadText, 1);
    range.setEnd(linkText, 4);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const before = selection?.toString();
    expect(before).toBe('ead targ');

    fireEvent.contextMenu(link);

    expect(window.getSelection()?.toString()).toBe(before);
    const { setData } = dispatchCopy();
    expect(setData).not.toHaveBeenCalled();
  });

  it('R4-S3 Right-clicking a link with a selection wholly inside it expands to the whole link block', () => {
    renderRichText('[example.com/spec.html](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'example.com/spec.html' });
    selectNodeText(link.firstChild as Text, 12, 17);
    expect(window.getSelection()?.toString()).toBe('spec.');

    fireEvent.contextMenu(link);

    expect(window.getSelection()?.toString()).toBe('example.com/spec.html');
  });

  it('R4-S4 Right-clicking blank space between blocks keeps the selection unchanged', () => {
    renderRichText('[spec](https://example.com/spec.html)\n\nTrailing paragraph');
    const link = screen.getByRole('link', { name: 'spec' });
    const body = screen.getByRole('region', { name: 'Message content' });
    selectNodeText(link.firstChild as Text);
    expect(window.getSelection()?.toString()).toBe('spec');

    // Chromium collapses a selection whose target lies outside it on right-button press.
    fireEvent.mouseDown(body, { button: 2 });
    clearSelection();
    fireEvent.contextMenu(body);
    expect(window.getSelection()?.toString()).toBe('spec');

    // A context menu outside the rich-text body never restores the snapshot.
    fireEvent.mouseDown(body, { button: 2 });
    clearSelection();
    fireEvent.contextMenu(document.body);
    expect(window.getSelection()?.toString()).toBe('');
  });
});

describe('read-only rich text selected-text copy stays verbatim', () => {
  it('R5-S2 Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text', () => {
    renderRichText('[example.com/spec.html](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'example.com/spec.html' });
    selectNodeText(link.firstChild as Text, 12, 17);

    const notPrevented = fireEvent.keyDown(link, { key: 'c', ctrlKey: true });

    expect(notPrevented).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('R5-S3 Context menu Copy with a non-collapsed selection copies the exact selected text', () => {
    renderRichText('[example.com/spec.html](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'example.com/spec.html' });
    selectNodeText(link.firstChild as Text, 12, 17);

    const { setData, event } = dispatchCopy();

    expect(event.defaultPrevented).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });
});

describe('read-only rich text link activation guards', () => {
  it('R6-S1 A plain primary click on a link keeps its existing activation', () => {
    const { onOpenFile } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    const notPrevented = fireEvent.click(button, { button: 0 });

    expect(notPrevented).toBe(true);
    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'docs/guide.md' });
  });

  it('R6-S2 A drag-selection gesture that releases over a link does not activate the link', () => {
    const { onOpenFile } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    fireEvent.mouseDown(button, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 0 });
    selectNodeText(button.firstChild as Text);
    fireEvent.mouseUp(button, { clientX: 40, clientY: 0 });
    fireEvent.click(button);

    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it('R6-S3 A non-primary pointer button never activates a workspace link button', () => {
    const { onOpenFile } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    fireEvent.click(button, { button: 1 });
    fireEvent.click(button, { button: 2 });

    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it('R6-S11 Keyboard activation of a link after a plain-text drag selection in the same block activates the link', async () => {
    const { onOpenFile } = renderRichText(
      'Prefix text [the runbook](docs/guide.md) and [spec](https://example.com/spec.html) tail'
    );
    const button = screen.getByRole('button', { name: 'the runbook' });
    const anchor = screen.getByRole('link', { name: 'spec' });
    const paragraph = button.closest('p')!;
    const leadText = paragraph.firstChild as Text;
    expect(leadText.textContent).toBe('Prefix text ');

    const dragSelectPrefix = async () => {
      fireEvent.mouseDown(paragraph, { button: 0, clientX: 0, clientY: 0 });
      selectNodeText(leadText, 0, 'Prefix'.length);
      fireEvent.mouseMove(document, { clientX: 50, clientY: 0 });
      fireEvent.mouseUp(paragraph, { clientX: 50, clientY: 0 });
      await Promise.resolve();
    };

    await dragSelectPrefix();
    expect(window.getSelection()?.toString()).toBe('Prefix');
    expect(fireEvent.click(button, { detail: 0 })).toBe(true);
    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'docs/guide.md' });

    onOpenFile.mockClear();
    await dragSelectPrefix();
    expect(fireEvent.click(anchor, { detail: 0 })).toBe(true);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it('a drag that releases over a link does not guard a later keyboard activation', async () => {
    const { onOpenFile } = renderRichText('Prefix text [the runbook](docs/guide.md) tail');
    const button = screen.getByRole('button', { name: 'the runbook' });
    const paragraph = button.closest('p')!;

    fireEvent.mouseDown(paragraph, { button: 0, clientX: 0, clientY: 0 });
    selectNodeText(paragraph.firstChild as Text, 0, 'Prefix'.length);
    fireEvent.mouseMove(button, { clientX: 40, clientY: 0 });
    fireEvent.mouseUp(button, { clientX: 40, clientY: 0 });
    // The gesture expires in the next task, after the click that ends it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The release click lands on the paragraph, not on the link. Clear the selection so the
    // selection guard cannot hide a stale drag guard.
    clearSelection();

    expect(fireEvent.click(button, { detail: 0 })).toBe(true);
    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'docs/guide.md' });
  });
});

describe('read-only rich text keyboard copy', () => {
  it('R8-S1 Cmd/Ctrl+C on a focused link with a collapsed selection copies the complete link target', () => {
    const { onOpenFile, unmount } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    const notPrevented = fireEvent.keyDown(button, { key: 'c', metaKey: true });

    expect(notPrevented).toBe(false);
    expect(writeText).toHaveBeenCalledWith('docs/guide.md');
    expect(onOpenFile).not.toHaveBeenCalled();

    unmount();
    writeText.mockClear();
    renderRichText('[spec](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'spec' });
    fireEvent.keyDown(link, { key: 'c', ctrlKey: true });
    expect(writeText).toHaveBeenCalledWith('https://example.com/spec.html');
  });

  it('R8-S2 Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text, not the link target', () => {
    renderRichText('[example.com/spec.html](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'example.com/spec.html' });
    selectNodeText(link.firstChild as Text, 12, 17);

    const notPrevented = fireEvent.keyDown(link, { key: 'c', metaKey: true });

    expect(notPrevented).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('R8-S4 Cmd/Ctrl+C and Cmd/Ctrl+A keep native behaviour in an editable target', () => {
    render(
      <RichTextBodyRegion label="Message content" inset={false}>
        <input aria-label="draft" defaultValue="abc" />
        <textarea aria-label="notes" defaultValue="abc" />
        <select aria-label="picker" defaultValue="a">
          <option value="a">a</option>
        </select>
        <div contentEditable aria-label="rich draft" suppressContentEditableWarning>
          typed
        </div>
      </RichTextBodyRegion>
    );
    const editableTargets = [
      screen.getByLabelText('draft'),
      screen.getByLabelText('notes'),
      screen.getByLabelText('picker'),
      screen.getByLabelText('rich draft'),
    ];

    for (const target of editableTargets) {
      expect(fireEvent.keyDown(target, { key: 'c', metaKey: true })).toBe(true);
      expect(fireEvent.keyDown(target, { key: 'a', metaKey: true })).toBe(true);
    }
    expect(writeText).not.toHaveBeenCalled();
  });

  it('R8-S5 A failed keyboard link copy leaves the clipboard unchanged and shows no feedback', async () => {
    writeText.mockRejectedValueOnce(new Error('clipboard denied'));
    const { onOpenFile } = renderRichText('[the runbook](docs/guide.md)');
    const button = screen.getByRole('button', { name: 'the runbook' });

    fireEvent.keyDown(button, { key: 'c', metaKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writeText).toHaveBeenCalledWith('docs/guide.md');
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('R8-S6 Existing shortcuts and arrow or typing keys are not intercepted in a read-only body', () => {
    renderRichText('[spec](https://example.com/spec.html)');
    const link = screen.getByRole('link', { name: 'spec' });

    const keys = [
      { key: 'ArrowLeft' },
      { key: 'ArrowRight' },
      { key: 'x' },
      { key: 'Escape' },
      { key: 'Enter' },
      { key: 'Enter', metaKey: true },
      { key: 'f', metaKey: true, shiftKey: true },
      { key: 'i', metaKey: true },
      { key: 's', metaKey: true },
      { key: 'c', ctrlKey: true, shiftKey: true },
      { key: 'a', ctrlKey: true, shiftKey: true },
    ];
    for (const init of keys) {
      expect(fireEvent.keyDown(link, init)).toBe(true);
    }
    expect(writeText).not.toHaveBeenCalled();
  });
});
