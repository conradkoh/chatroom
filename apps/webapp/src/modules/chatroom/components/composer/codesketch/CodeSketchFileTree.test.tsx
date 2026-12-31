import { fireEvent, render, screen } from '@testing-library/react';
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
