import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';

import { CodeSketchFileTree, type CodeSketchFileTreeProps } from './CodeSketchFileTree';

function renderTree(
  entries: { kind: 'folder' | 'file'; path: string; content?: string }[] = [
    { kind: 'folder', path: 'src' },
    { kind: 'file', path: 'src/a.ts', content: '' },
    { kind: 'file', path: 'root.ts', content: '' },
  ]
) {
  const onRename = vi.fn<CodeSketchFileTreeProps['onRename']>(() => null);
  const props = {
    entries: entries.map((e) =>
      e.kind === 'file'
        ? { kind: 'file' as const, path: e.path, content: e.content ?? '' }
        : { kind: 'folder' as const, path: e.path }
    ),
    selectedPath: null,
    onSelect: vi.fn(() => null),
    onCreate: vi.fn(() => null),
    onRename,
    onDeleteRequest: vi.fn(() => null),
  };
  render(<CodeSketchFileTree {...props} />);
  return props;
}

describe('CodeSketchFileTree desktop rows', () => {
  test('desktop rows use compact VSCode height classes', () => {
    renderTree();
    const row = document.querySelector('[data-codesketch-tree-row="src"]');
    expect(row?.className).toContain('lg:h-6');
    expect(row?.className).toContain('h-10');
  });

  test('right-click on a folder offers New File and New Folder inside it', () => {
    const props = renderTree();
    const row = document.querySelector('[data-codesketch-tree-row="src"]');
    if (!row) throw new Error('folder row missing');
    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByText('New Folder'));
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'domain' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onCreate).toHaveBeenCalledWith('src', 'folder', 'domain');
  });

  test('right-click on a file offers Rename and Delete only', () => {
    const props = renderTree();
    const row = document.querySelector('[data-codesketch-tree-row="src/a.ts"]');
    if (!row) throw new Error('file row missing');
    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    expect(screen.getByText('Rename')).toBeTruthy();
    fireEvent.click(screen.getByText('Delete'));
    expect(props.onDeleteRequest).toHaveBeenCalledWith('src/a.ts', 'file', 1);
  });

  test('right-click on empty tree space creates at the root', () => {
    const props = renderTree();
    fireEvent.contextMenu(screen.getByRole('tree'), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByText('New File'));
    const input = screen.getByLabelText('New file name');
    fireEvent.change(input, { target: { value: 'b.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onCreate).toHaveBeenCalledWith(null, 'file', 'b.ts');
  });
});

describe('CodeSketchFileTree rename selection and layout', () => {
  test('renaming a file selects only the stem with the caret after it', async () => {
    renderTree([
      { kind: 'folder', path: 'src' },
      { kind: 'file', path: 'src/auth/login.ts', content: '' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Rename login.ts' }));
    const input = screen.getByLabelText('Rename login.ts') as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
  });

  test('renaming a folder selects the full name', async () => {
    renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'Rename src' }));
    const input = screen.getByLabelText('Rename src') as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(3);
  });

  test('duplicate rename error stays in a row that grows past the fixed height', () => {
    const props = renderTree();
    props.onRename.mockReturnValue('duplicate_name');
    fireEvent.click(screen.getByRole('button', { name: 'Rename root.ts' }));
    const input = screen.getByLabelText('Rename root.ts');
    fireEvent.change(input, { target: { value: 'src' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const row = document.querySelector('[data-codesketch-tree-row="root.ts"]');
    if (!row) throw new Error('row missing');
    expect(row.textContent).toContain('A file or folder with this name already exists here.');
    const tokens = (row.className as string).split(/\s+/);
    expect(tokens).toContain('min-h-10');
    expect(tokens).not.toContain('h-10');
  });

  test('Escape then blur commits nothing', () => {
    const props = renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'Rename root.ts' }));
    const input = screen.getByLabelText('Rename root.ts');
    fireEvent.change(input, { target: { value: 'changed.ts' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(props.onRename).not.toHaveBeenCalled();
  });

  test('create inside a folder renders at child depth after the folder row', () => {
    renderTree();
    fireEvent.click(screen.getByRole('button', { name: 'New file in src' }));
    const input = screen.getByLabelText('New file name');
    const folderRow = document.querySelector('[data-codesketch-tree-row="src"]');
    if (!folderRow) throw new Error('folder row missing');
    expect(
      folderRow.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const createRow = document.querySelector('[data-codesketch-create-row]');
    if (!createRow) throw new Error('create row missing');
    expect((createRow as HTMLElement).style.paddingLeft).toBe('24px');
    expect((folderRow as HTMLElement).style.paddingLeft).toBe('8px');
  });

  test('desktop folder create action shares the hover visibility rule', () => {
    renderTree();
    const button = screen.getByRole('button', { name: 'New file in src' });
    const group = button.closest('span');
    expect(group?.className).toContain('lg:opacity-0');
    expect(group?.className).toContain('lg:group-hover:opacity-100');
  });
});

describe('CodeSketchFileTree create-name selection', () => {
  test('New file focuses the input with the placeholder fully selected; typing replaces it', async () => {
    const user = userEvent.setup();
    renderTree();
    await user.click(screen.getByText('New file'));
    const input = screen.getByLabelText('New file name') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('untitled.ts');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    await user.keyboard('x');
    expect(input.value).toBe('x');
  });

  test('New folder focuses the input with the placeholder fully selected', async () => {
    const user = userEvent.setup();
    renderTree();
    await user.click(screen.getByText('New folder'));
    const input = screen.getByLabelText('New folder name') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Untitled folder');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  test('starting create again re-selects the fresh placeholder', () => {
    renderTree();
    fireEvent.click(screen.getByText('New file'));
    const first = screen.getByLabelText('New file name') as HTMLInputElement;
    fireEvent.change(first, { target: { value: 'abc.ts' } });
    fireEvent.click(screen.getByText('New file'));
    const second = screen.getByLabelText('New file name') as HTMLInputElement;
    expect(second.value).toBe('untitled.ts');
    expect(document.activeElement).toBe(second);
    expect(second.selectionStart).toBe(0);
    expect(second.selectionEnd).toBe(second.value.length);
  });
});
