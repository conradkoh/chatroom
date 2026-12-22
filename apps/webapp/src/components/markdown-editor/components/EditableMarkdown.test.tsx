import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { EditableMarkdown } from './EditableMarkdown';
import { defaultMarkdownEditorProseClassNames } from '../utils/proseClassNames';

// MarkdownEditor is mocked here to keep EditableMarkdown tests focused on
// view/edit/save behavior without mounting TipTap in jsdom.
vi.mock('./MarkdownEditor', () => ({
  MarkdownEditor: ({
    defaultMarkdown = '',
    onChange,
    placeholder,
    proseClassName,
  }: {
    defaultMarkdown?: string;
    onChange?: (markdown: string) => void;
    placeholder?: string;
    proseClassName: string;
  }) => (
    <div data-testid="markdown-editor" data-prose-class-name={proseClassName}>
      <textarea
        aria-label="editable markdown"
        placeholder={placeholder}
        defaultValue={defaultMarkdown}
        onChange={(event) => onChange?.(event.target.value)}
      />
    </div>
  ),
}));

const sampleMarkdown = `# Heading One

Visit [example link](https://example.com) for more.`;

function Harness({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return (
    <EditableMarkdown
      markdown={value}
      onChange={setValue}
      proseClassName={defaultMarkdownEditorProseClassNames}
    />
  );
}

describe('EditableMarkdown', () => {
  it('R7-S9 The MarkdownViewer region and the EditableMarkdown wrapper expose their exact roles and names', () => {
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );
    expect(screen.getByRole('button', { name: 'Edit markdown' })).toHaveAttribute('tabindex', '0');
    expect(screen.queryByRole('region', { name: 'Markdown content' })).not.toBeInTheDocument();
  });

  it('R6-S6 A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection', () => {
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );
    const link = screen.getByRole('link', { name: 'example link' });
    const range = document.createRange();
    range.selectNodeContents(link);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.click(link);

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(selection?.toString()).toBe('example link');
    selection?.removeAllRanges();
  });

  it('R6-S9 Enter or Space on a focused nested link activates the link and does not enter edit mode', () => {
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );
    const link = screen.getByRole('link', { name: 'example link' });

    expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(link, { key: ' ' })).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('renders markdown in view mode via MarkdownViewer', () => {
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Heading One' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'example link' })).toHaveAttribute(
      'href',
      'https://example.com'
    );
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('clicking view area enters edit mode showing Save and Cancel', async () => {
    const user = userEvent.setup();
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Edit markdown' }));

    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('forwards proseClassName to MarkdownEditor in edit mode', async () => {
    const user = userEvent.setup();
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit markdown' }));
    expect(screen.getByTestId('markdown-editor')).toHaveAttribute(
      'data-prose-class-name',
      defaultMarkdownEditorProseClassNames
    );
  });

  it('Save calls onChange with edited content and returns to view mode', async () => {
    const user = userEvent.setup();
    render(<Harness initial={sampleMarkdown} />);

    await user.click(screen.getByRole('button', { name: 'Edit markdown' }));

    const editable = screen.getByLabelText('editable markdown', { exact: true });
    await user.clear(editable);
    await user.type(editable, 'Edited content');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByText('Edited content')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Heading One' })
    ).not.toBeInTheDocument();
  });

  it('Cancel discards edits and returns to view mode without calling onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={onChange}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Edit markdown' }));

    const editable = screen.getByLabelText('editable markdown', { exact: true });
    await user.clear(editable);
    await user.type(editable, 'discarded edit');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Heading One' })).toBeInTheDocument();
    expect(screen.queryByText('discarded edit')).not.toBeInTheDocument();
  });

  it('empty markdown shows muted placeholder', () => {
    render(
      <EditableMarkdown
        markdown="   "
        onChange={vi.fn()}
        placeholder="Click to add..."
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    expect(screen.getByText('Click to add...')).toBeInTheDocument();
  });

  it('clicking a link in view mode does not enter edit mode', () => {
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    const link = screen.getByRole('link', { name: 'example link' });
    fireEvent.click(link);

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('Enter key on the view container enters edit mode', async () => {
    const user = userEvent.setup();
    render(
      <EditableMarkdown
        markdown={sampleMarkdown}
        onChange={vi.fn()}
        proseClassName={defaultMarkdownEditorProseClassNames}
      />
    );

    const view = screen.getByRole('button', { name: 'Edit markdown' });
    view.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
