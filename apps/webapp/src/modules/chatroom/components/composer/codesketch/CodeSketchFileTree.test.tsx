import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeSketchEntry } from '@workspace/shared/domain/codesketch';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';

import { CodeSketchFileTree, type CodeSketchFileTreeProps } from './CodeSketchFileTree';
import { addEntry, renameEntry } from './codesketchTree';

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
    onCreate: vi.fn<CodeSketchFileTreeProps['onCreate']>(() => null),
    onRename,
    onDeleteRequest: vi.fn(() => null),
  };
  render(<CodeSketchFileTree {...props} />);
  return props;
}

type TreeEntrySeed = { kind: 'folder' | 'file'; path: string; content?: string };

/** Tree wired to the real pure helpers so commits produce real rows. */
function StatefulFileTree({ initial }: { initial: TreeEntrySeed[] }) {
  const [entries, setEntries] = useState<CodeSketchEntry[]>(() =>
    initial.map((e) =>
      e.kind === 'file'
        ? { kind: 'file' as const, path: e.path, content: e.content ?? '' }
        : { kind: 'folder' as const, path: e.path }
    )
  );
  const onCreate: CodeSketchFileTreeProps['onCreate'] = (parentPath, kind, name) => {
    const result = addEntry(entries, parentPath, kind, name);
    if (!result.ok) return result.error;
    setEntries(result.entries);
    return null;
  };
  const onRename: CodeSketchFileTreeProps['onRename'] = (path, name) => {
    const result = renameEntry(entries, path, name);
    if (!result.ok) return result.error;
    setEntries(result.entries);
    return null;
  };
  return (
    <CodeSketchFileTree
      entries={entries}
      selectedPath={null}
      onSelect={() => null}
      onCreate={onCreate}
      onRename={onRename}
      onDeleteRequest={() => null}
    />
  );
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

describe('CodeSketchFileTree whole-pane empty-area context menu', () => {
  const menuItemTexts = () =>
    screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());

  test('toolbar-strip right-click opens the empty menu with New File then New Folder', () => {
    renderTree();
    const toolbar = screen.getByText('Files').closest('div');
    if (!toolbar) throw new Error('toolbar strip missing');
    fireEvent.contextMenu(toolbar, { clientX: 5, clientY: 5 });
    expect(menuItemTexts()).toEqual(['New File', 'New Folder']);
  });

  test('scroll-area empty-space right-click opens the empty menu in order', () => {
    renderTree();
    fireEvent.contextMenu(screen.getByRole('tree'), { clientX: 5, clientY: 5 });
    expect(menuItemTexts()).toEqual(['New File', 'New Folder']);
  });

  test('No files yet area right-click opens the empty menu in order', () => {
    renderTree([]);
    fireEvent.contextMenu(screen.getByText('No files yet.'), { clientX: 5, clientY: 5 });
    expect(menuItemTexts()).toEqual(['New File', 'New Folder']);
  });

  test('dismissing the empty menu starts no create and lands focus on the tree container', async () => {
    const props = renderTree();
    const tree = screen.getByRole('tree');
    expect(tree.getAttribute('tabindex')).toBe('-1');
    fireEvent.contextMenu(tree, { clientX: 5, clientY: 5 });
    expect(menuItemTexts()).toEqual(['New File', 'New Folder']);
    await userEvent.setup().click(document.body);
    await waitFor(() => expect(screen.queryAllByRole('menuitem')).toHaveLength(0));
    await waitFor(() => expect(document.activeElement).toBe(tree));
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  test('choosing New File from the empty menu focuses the name input for immediate typing', async () => {
    const props = renderTree();
    fireEvent.contextMenu(screen.getByRole('tree'), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByText('New File'));
    const input = screen.getByLabelText('New file name') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    await userEvent.setup().keyboard('typed.ts');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onCreate).toHaveBeenCalledWith(null, 'file', 'typed.ts');
  });
});

describe('CodeSketchFileTree focus landings', () => {
  test('Escape during a toolbar create returns focus to the New file toolbar button', async () => {
    const props = renderTree();
    const user = userEvent.setup();
    const toolbarButton = screen.getByText('New file');
    await user.click(toolbarButton);
    expect(screen.getByLabelText('New file name')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(props.onCreate).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(toolbarButton));
  });

  test('Escape during a context-menu create returns focus to the tree container', async () => {
    const props = renderTree();
    const user = userEvent.setup();
    fireEvent.contextMenu(screen.getByRole('tree'), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByText('New Folder'));
    expect(screen.getByLabelText('New folder name')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(props.onCreate).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tree')));
  });

  test('folder create by Enter lands focus on the new folder row label', async () => {
    const user = userEvent.setup();
    render(<StatefulFileTree initial={[{ kind: 'file', path: 'root.ts', content: '' }]} />);
    await user.click(screen.getByText('New folder'));
    await user.keyboard('domain');
    await user.keyboard('{Enter}');
    const row = document.querySelector('[data-codesketch-tree-row="domain"]');
    if (!row) throw new Error('new folder row missing');
    const label = row.querySelector('[data-codesketch-row-label]');
    expect(label).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(label));
  });

  test('rename by Enter lands focus on the renamed row label', async () => {
    render(<StatefulFileTree initial={[{ kind: 'file', path: 'root.ts', content: '' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename root.ts' }));
    const input = screen.getByLabelText('Rename root.ts');
    fireEvent.change(input, { target: { value: 'renamed.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const row = document.querySelector('[data-codesketch-tree-row="renamed.ts"]');
    if (!row) throw new Error('renamed row missing');
    const label = row.querySelector('[data-codesketch-row-label]');
    await waitFor(() => expect(document.activeElement).toBe(label));
  });

  test('invalid create name keeps focus in the input with the inline error', async () => {
    const props = renderTree();
    props.onCreate.mockReturnValue('empty_name');
    const user = userEvent.setup();
    await user.click(screen.getByText('New file'));
    const input = screen.getByLabelText('New file name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    await user.keyboard('{Enter}');
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(document.activeElement).toBe(input);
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
