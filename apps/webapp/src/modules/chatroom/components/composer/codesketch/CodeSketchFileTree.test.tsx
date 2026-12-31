import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';

import { CodeSketchFileTree } from './CodeSketchFileTree';

function renderTree() {
  const props = {
    entries: [
      { kind: 'folder' as const, path: 'src' },
      { kind: 'file' as const, path: 'src/a.ts', content: '' },
      { kind: 'file' as const, path: 'root.ts', content: '' },
    ],
    selectedPath: null,
    onSelect: vi.fn(() => null),
    onCreate: vi.fn(() => null),
    onRename: vi.fn(() => null),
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
