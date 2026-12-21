import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AttachmentMarkdownModal } from './AttachmentMarkdownModal';
import { backlogProseClassNames } from '../../components/markdown-utils';

vi.mock('next/dynamic', () => ({
  default: () => {
    const MockEditor = (props: Record<string, unknown>) => {
      const { value, onChange, initialClickCoords, ...rest } = props as {
        value: string;
        onChange: (md: string) => void;
        initialClickCoords?: { left: number; top: number } | null;
      };
      return (
        <textarea
          data-testid="attachment-rich-text-editor"
          data-initial-click-coords={
            initialClickCoords ? `${initialClickCoords.left},${initialClickCoords.top}` : ''
          }
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...rest}
        />
      );
    };
    MockEditor.displayName = 'MockRichTextEditor';
    return MockEditor;
  },
}));

vi.mock('@/components/ui/fixed-modal', () => ({
  FixedModal: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div data-testid="modal">{children}</div> : null,
  FixedModalContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const LONG_PATH =
  'apps/webapp/src/modules/chatroom/workspace/components/some/very/deep/nested/path/ThatIsWayTooLongForOneLineWithoutWrapping.ts';

describe('AttachmentMarkdownModal', () => {
  /**
   * jsdom has no layout, so this pins the prose root's class list only. The layout claim — a long
   * path wraps instead of widening its container — is proven in the browser by
   * `tests/e2e/specs/downstream/document-overflow.spec.ts`.
   */
  it('renders a long file path inside a prose root that clips horizontal overflow', () => {
    const { container } = render(
      <AttachmentMarkdownModal
        isOpen
        onClose={() => {}}
        title="Attached Task"
        content={`\`${LONG_PATH}\``}
        proseClassName={backlogProseClassNames}
      />
    );
    expect(screen.getByText(LONG_PATH)).toBeInTheDocument();
    const proseRoot = container.querySelector('.overflow-x-hidden');
    expect(proseRoot).toBeTruthy();
    expect(proseRoot?.className).toMatch(/break-words/);
  });

  it('clicking content enters edit mode when editable', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="Edit me"
        proseClassName={backlogProseClassNames}
      />
    );

    fireEvent.click(screen.getByText('Edit me'));

    expect(screen.getByTestId('attachment-rich-text-editor')).toBeInTheDocument();
    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByText('Cancel')).toBeInTheDocument();
  });

  it('clicking a link does not enter edit mode when content has [label](url)', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="See [docs](https://example.com) for details"
        proseClassName={backlogProseClassNames}
      />
    );

    fireEvent.click(screen.getByRole('link', { name: 'docs' }));

    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('content with lone [ bracket is clickable for edit', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="Prefix [ suffix"
        proseClassName={backlogProseClassNames}
      />
    );

    fireEvent.click(screen.getByText('Prefix [ suffix'));

    expect(screen.getByTestId('attachment-rich-text-editor')).toBeInTheDocument();
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it('R7-S1 Each read-only rich-text body is one focus stop with an accessible role and exact name', () => {
    const { unmount } = render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="Edit me"
        proseClassName={backlogProseClassNames}
      />
    );
    const editableBody = screen.getByRole('button', { name: 'Edit attachment content' });
    expect(editableBody).toHaveAttribute('tabindex', '0');

    unmount();
    render(
      <AttachmentMarkdownModal
        isOpen
        onClose={() => {}}
        title="Backlog Item"
        content="Read only"
        proseClassName={backlogProseClassNames}
      />
    );
    const readOnlyBody = screen.getByRole('region', { name: 'Attachment content' });
    expect(readOnlyBody).toHaveAttribute('tabindex', '0');
  });

  it('R6-S5 Clicking a link or interactive control inside a click-to-edit wrapper does not enter edit mode', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="See [docs](https://example.com) for details"
        proseClassName={backlogProseClassNames}
      />
    );

    fireEvent.click(screen.getByRole('link', { name: 'docs' }));

    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('R6-S6 A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="Edit me"
        proseClassName={backlogProseClassNames}
      />
    );
    screen.getByRole('button', { name: 'Edit attachment content' });
    const text = screen.getByText('Edit me');
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.click(text);

    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
    expect(selection?.toString()).toBe('Edit me');

    selection?.removeAllRanges();
    fireEvent.mouseDown(text, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 0 });
    fireEvent.mouseUp(text, { clientX: 30, clientY: 0 });
    fireEvent.click(text);
    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('R6-S7 Right-click inside a click-to-edit wrapper does not enter edit mode', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="Edit me"
        proseClassName={backlogProseClassNames}
      />
    );
    const wrapper = screen.getByRole('button', { name: 'Edit attachment content' });

    fireEvent.contextMenu(wrapper);
    fireEvent.click(wrapper, { button: 2 });

    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('R6-S9 Enter or Space on a focused nested link activates the link and does not enter edit mode', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="See [docs](https://example.com) for details"
        proseClassName={backlogProseClassNames}
      />
    );
    const link = screen.getByRole('link', { name: 'docs' });

    expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(link, { key: ' ' })).toBe(true);
    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('R6-S10 Tab moves focus from the wrapper to its links without entering edit mode', async () => {
    const user = userEvent.setup();
    render(
      <AttachmentMarkdownModal
        isOpen
        editable
        onSave={vi.fn()}
        onClose={() => {}}
        title="Backlog Item"
        content="See [docs](https://example.com) for details"
        proseClassName={backlogProseClassNames}
      />
    );
    const wrapper = screen.getByRole('button', { name: 'Edit attachment content' });
    wrapper.focus();

    await user.tab();

    expect(screen.getByRole('link', { name: 'docs' })).toHaveFocus();
    expect(screen.queryByTestId('attachment-rich-text-editor')).not.toBeInTheDocument();
  });

  it('read-only modal does not show Save button', () => {
    render(
      <AttachmentMarkdownModal
        isOpen
        onClose={() => {}}
        title="Backlog Item"
        content="Read only"
        proseClassName={backlogProseClassNames}
      />
    );

    expect(screen.queryByText('Save')).not.toBeInTheDocument();
    expect(screen.queryByText('Edit')).not.toBeInTheDocument();
  });
});
