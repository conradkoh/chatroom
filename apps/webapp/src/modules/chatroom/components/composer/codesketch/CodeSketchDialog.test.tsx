import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CodeSketchDialog } from './CodeSketchDialog';

type DraftRow = {
  _id: string;
  name: string;
  fileCount: number;
  contentChars: number;
  updatedAt: number;
};
type WriteDraftResult = { updatedAt: number; fileCount: number; contentChars: number };
type DraftData = {
  _id: string;
  name: string;
  entries: { kind: 'file'; path: string; content: string }[] | { kind: 'folder'; path: string }[];
  fileCount: number;
  contentChars: number;
  updatedAt: number;
};

const mocks = vi.hoisted(() => ({
  drafts: [] as DraftRow[] | undefined,
  draftById: {} as Record<string, DraftData | undefined>,
  listError: false,
  createDraft: vi.fn(),
  copyDraft: vi.fn(),
  deleteDraft: vi.fn(),
  writeDraft: vi.fn(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    codesketches: {
      listDrafts: 'codesketches:listDrafts',
      getDraft: 'codesketches:getDraft',
      createDraft: 'codesketches:createDraft',
      copyDraft: 'codesketches:copyDraft',
      deleteDraft: 'codesketches:deleteDraft',
      writeDraft: 'codesketches:writeDraft',
    },
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: string, args?: { draftId?: string }) => {
    if (query === 'codesketches:listDrafts') {
      if (mocks.listError) throw new Error('load failed');
      return mocks.drafts;
    }
    if (query === 'codesketches:getDraft') {
      return args?.draftId ? mocks.draftById[args.draftId] : undefined;
    }
    return undefined;
  },
  useSessionMutation: (ref: string) =>
    ({
      'codesketches:createDraft': mocks.createDraft,
      'codesketches:copyDraft': mocks.copyDraft,
      'codesketches:deleteDraft': mocks.deleteDraft,
      'codesketches:writeDraft': mocks.writeDraft,
    })[ref] ?? vi.fn(),
}));

function emptyDraft(id: string, name = 'Untitled codesketch'): DraftData {
  return { _id: id, name, entries: [], fileCount: 0, contentChars: 0, updatedAt: 1 };
}

function renderDialog(onAttach = vi.fn(() => true)) {
  const onOpenChange = vi.fn();
  const utils = render(<CodeSketchDialog open onOpenChange={onOpenChange} onAttach={onAttach} />);
  return { ...utils, onOpenChange, onAttach };
}

function seedDraft(name = 'Auth redesign') {
  mocks.drafts = [{ _id: 'd1', name, fileCount: 1, contentChars: 1, updatedAt: 1 }];
  mocks.draftById['d1'] = {
    _id: 'd1',
    name,
    entries: [{ kind: 'file', path: 'a.ts', content: 'x' }],
    fileCount: 1,
    contentChars: 1,
    updatedAt: 1,
  };
}

async function openDraftEditor(name = 'Auth redesign') {
  seedDraft(name);
  renderDialog();
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  return screen.findByRole('button', { name: 'Edit codesketch name' });
}

function seedMainDraft() {
  mocks.drafts = [
    { _id: 'd1', name: 'Auth redesign', fileCount: 2, contentChars: 0, updatedAt: 1 },
  ];
  mocks.draftById['d1'] = {
    _id: 'd1',
    name: 'Auth redesign',
    entries: [
      { kind: 'file', path: 'main.ts', content: '' },
      { kind: 'file', path: 'src/service.ts', content: 'export const service = 1;' },
    ],
    fileCount: 2,
    contentChars: 0,
    updatedAt: 1,
  };
}

async function openMainFile() {
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await screen.findByRole('button', { name: 'Edit codesketch name' });
  return (await screen.findAllByLabelText('Edit main.ts'))[0]! as HTMLTextAreaElement;
}

async function startNameEdit() {
  await userEvent.click(await screen.findByRole('button', { name: 'Edit codesketch name' }));
  return (await screen.findByLabelText('codesketch name')) as HTMLInputElement;
}

function findEditorHeader(from: HTMLElement): HTMLElement {
  const back = screen.getByRole('button', { name: /Back to drafts/ });
  let el: HTMLElement | null = from;
  while (el && !el.contains(back)) el = el.parentElement;
  if (!el) throw new Error('editor header not found');
  return el;
}

function expectFloatingNameError(alert: HTMLElement) {
  const alertClasses = alert.className.split(/\s+/);
  expect(alertClasses).toContain('absolute');
  expect(alertClasses).toContain('left-0');
  expect(alertClasses).toContain('top-full');
  expect(alertClasses).toContain('z-10');
  expect(alertClasses).toContain('w-full');
  expect(alertClasses).toContain('pointer-events-none');
  expect(alertClasses).toContain('bg-chatroom-bg-primary');
  expect(alertClasses).toContain('px-1');
  expect(alertClasses).toContain('py-0.5');
  expect(alertClasses).toContain('text-[11px]');
  expect(alertClasses).toContain('leading-4');
  expect(alertClasses).toContain('text-chatroom-status-error');
  expect(alertClasses).not.toContain('min-h-4');
  expect(alertClasses).not.toContain('truncate');
  expect(alertClasses).not.toContain('whitespace-nowrap');
}

describe('CodeSketchDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.drafts = [];
    mocks.draftById = {};
    mocks.listError = false;
    mocks.createDraft.mockResolvedValue({ draftId: 'd1' });
    mocks.copyDraft.mockResolvedValue({ draftId: 'd-copy' });
    mocks.deleteDraft.mockResolvedValue({ deleted: true });
    mocks.writeDraft.mockResolvedValue({ updatedAt: 2, fileCount: 1, contentChars: 3 });
    mocks.draftById['d1'] = emptyDraft('d1');
  });

  it('shows empty draft list state', async () => {
    renderDialog();
    expect(await screen.findByText('No codesketch drafts yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New codesketch/ })).toBeInTheDocument();
  });

  it('shows draft list load error with retry', async () => {
    mocks.listError = true;
    renderDialog();
    expect(await screen.findByText('Could not load your codesketch drafts.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });

  it('Retry reloads the drafts query and recovers to rows', async () => {
    mocks.listError = true;
    renderDialog();
    expect(await screen.findByText('Could not load your codesketch drafts.')).toBeInTheDocument();
    mocks.listError = false;
    mocks.drafts = [
      { _id: 'd1', name: 'Recovered sketch', fileCount: 1, contentChars: 1, updatedAt: 1 },
    ];
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('Recovered sketch')).toBeInTheDocument();
  });

  it('Copy shows Copying… only during copy and disables the other row actions', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    mocks.draftById['d-copy'] = emptyDraft('d-copy', 'Auth redesign copy');
    let resolveCopy: (value: { draftId: string }) => void = () => {};
    mocks.copyDraft.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        })
    );
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('button', { name: 'Copying…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    resolveCopy({ draftId: 'd-copy' });
    expect(await screen.findByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
  });

  it('Delete shows Deleting… only during delete and never Copying… on that row', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    let resolveDelete: (value: { deleted: boolean }) => void = () => {};
    mocks.deleteDraft.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve;
        })
    );
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Copying…' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
    resolveDelete({ deleted: true });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
  });

  it('Enter on the focused row main button opens the draft', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    mocks.draftById['d1'] = {
      _id: 'd1',
      name: 'Auth redesign',
      entries: [{ kind: 'file', path: 'a.ts', content: 'x' }],
      fileCount: 1,
      contentChars: 1,
      updatedAt: 1,
    };
    renderDialog();
    const badge = screen.getByText('Draft');
    expect(badge.className).toContain('rounded-none');
    expect(badge.className.split(/\s+/)).not.toContain('rounded-full');
    const mainButton = await screen.findByRole('button', { name: /Auth redesign/ });
    mainButton.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
  });

  it('creates a codesketch, creates a file, attaches without sending', async () => {
    const { onAttach, onOpenChange } = renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /New codesketch/ }));
    // Editor opens for d1 with the name as a display title, not an input
    expect(await screen.findByText('Untitled codesketch')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();

    // Zero files: attach disabled
    expect(
      screen
        .getAllByRole('button', { name: 'Attach to chat' })
        .every((b) => (b as HTMLButtonElement).disabled)
    ).toBe(true);

    // Create a file via desktop tree (first New file button)
    const newFileButtons = screen.getAllByRole('button', { name: /New file/ });
    await userEvent.click(newFileButtons[0]!);
    const createInput = await screen.findByLabelText('New file name');
    fireEvent.change(createInput, { target: { value: 'auth.ts' } });
    fireEvent.keyDown(createInput, { key: 'Enter' });

    // File create switches the mobile screen to the file, so both editor
    // instances render a textarea for the new file; query all of them.
    expect((await screen.findAllByLabelText('Edit auth.ts')).length).toBeGreaterThan(0);

    const attachButtons = screen.getAllByRole('button', { name: 'Attach to chat' });
    await userEvent.click(attachButtons[0]!);
    await waitFor(() => expect(onAttach).toHaveBeenCalled());
    expect(onAttach).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1', fileCount: 1 }));
    expect(mocks.writeDraft).toHaveBeenCalled();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('focuses the code editor after creating a file, and never on ordinary selection', async () => {
    await openDraftEditor();
    const newFileButtons = screen.getAllByRole('button', { name: 'New file' });
    await userEvent.click(newFileButtons[0]!);
    const createInput = await screen.findByLabelText('New file name');
    fireEvent.change(createInput, { target: { value: 'new.ts' } });
    fireEvent.keyDown(createInput, { key: 'Enter' });

    const editors = await screen.findAllByLabelText('Edit new.ts');
    await waitFor(() => expect(editors).toContain(document.activeElement));
    const focusedEditor = document.activeElement as HTMLTextAreaElement;
    expect(focusedEditor.selectionStart).toBe(0);
    await userEvent.keyboard('const x = 1;');
    expect(focusedEditor.value).toContain('const x = 1;');

    const rowButton = screen.getAllByRole('button', { name: 'a.ts' })[0]!;
    await userEvent.click(rowButton);
    const aEditors = await screen.findAllByLabelText('Edit a.ts');
    expect(document.activeElement).toBe(rowButton);
    expect(aEditors).not.toContain(document.activeElement);
  });

  it('switches to the mobile file screen and focuses its editor after creating a file there', async () => {
    await openDraftEditor();
    const newFileButtons = screen.getAllByRole('button', { name: 'New file' });
    await userEvent.click(newFileButtons[newFileButtons.length - 1]!);
    const createInput = await screen.findByLabelText('New file name');
    fireEvent.change(createInput, { target: { value: 'mobile.ts' } });
    fireEvent.keyDown(createInput, { key: 'Enter' });

    expect(await screen.findByRole('button', { name: 'Files' })).toBeInTheDocument();
    const editors = await screen.findAllByLabelText('Edit mobile.ts');
    await waitFor(() => expect(editors).toContain(document.activeElement));
    expect((document.activeElement as HTMLTextAreaElement).selectionStart).toBe(0);
  });

  it('shows save error and keeps local text', async () => {
    mocks.writeDraft.mockRejectedValue(new Error('network down'));
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /New codesketch/ }));
    await screen.findByRole('button', { name: 'Edit codesketch name' });
    const newFileButtons = await screen.findAllByRole('button', { name: /New file/ });
    await userEvent.click(newFileButtons[0]!);
    const createInput = await screen.findByLabelText('New file name');
    fireEvent.keyDown(createInput, { key: 'Enter' });
    // Desktop instance first; the mobile instance mounts beside it.
    const editor = (await screen.findAllByLabelText('Edit untitled.ts'))[0]!;
    fireEvent.change(editor, { target: { value: 'typed text' } });
    // Debounce 800ms (real timers) then saving fails
    await waitFor(() => expect(mocks.writeDraft).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() => expect(screen.getAllByText(/Could not save/).length).toBeGreaterThan(0), {
      timeout: 3000,
    });
    expect((editor as HTMLTextAreaElement).value).toBe('typed text');
  }, 8000);

  it('reopen after viewing a draft lands on the draft list', async () => {
    const { rerender, onOpenChange } = renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /New codesketch/ }));
    expect(await screen.findByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();

    rerender(
      <CodeSketchDialog open={false} onOpenChange={onOpenChange} onAttach={vi.fn(() => true)} />
    );
    rerender(<CodeSketchDialog open onOpenChange={onOpenChange} onAttach={vi.fn(() => true)} />);

    expect(await screen.findByText('Your codesketch drafts')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('shows a Draft tag per row in mocked newest-first order', async () => {
    mocks.drafts = [
      { _id: 'd2', name: 'Newer sketch', fileCount: 1, contentChars: 10, updatedAt: 200 },
      { _id: 'd1', name: 'Older sketch', fileCount: 3, contentChars: 30, updatedAt: 100 },
    ];
    renderDialog();
    expect(await screen.findAllByText('Draft')).toHaveLength(2);
    const newer = await screen.findByText('Newer sketch');
    const older = screen.getByText('Older sketch');
    expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('clicking a draft row body opens that draft', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    mocks.draftById['d1'] = {
      _id: 'd1',
      name: 'Auth redesign',
      entries: [{ kind: 'file', path: 'a.ts', content: 'x' }],
      fileCount: 1,
      contentChars: 1,
      updatedAt: 1,
    };
    renderDialog();
    await userEvent.click(await screen.findByText('Auth redesign'));
    expect(await screen.findByText('Auth redesign')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
  });

  it('Copy does not open the row draft, and a busy row does not open', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    mocks.copyDraft.mockImplementation(() => new Promise(() => {}));
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(mocks.copyDraft).toHaveBeenCalledWith({ draftId: 'd1' });
    await userEvent.click(screen.getByText('Auth redesign'));
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('Delete asks for confirmation without opening the row draft', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete draft "Auth redesign"?')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
  });

  it('shows Back to drafts in the editor header and returns to the list', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 1, updatedAt: 1 },
    ];
    mocks.draftById['d1'] = {
      _id: 'd1',
      name: 'Auth redesign',
      entries: [{ kind: 'file', path: 'a.ts', content: 'x' }],
      fileCount: 1,
      contentChars: 1,
      updatedAt: 1,
    };
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const back = await screen.findByRole('button', { name: /Back to drafts/ });
    expect(back.className).not.toContain('lg:hidden');
    await userEvent.click(back);
    expect(await screen.findByText('Your codesketch drafts')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('shows the codesketch name as a title with an edit affordance and no persistent input', async () => {
    await openDraftEditor();
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('clicking the codesketch name text focuses the input with the caret at the end', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    expect(nameInput.value).toBe('Auth redesign');
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.selectionStart).toBe('Auth redesign'.length);
    expect(nameInput.selectionEnd).toBe('Auth redesign'.length);
    expect(nameInput.className).toContain('focus:border-chatroom-accent');
    expect(nameInput.className).toContain('w-full');
    expect(nameInput.className).toContain('min-w-0');
    expect(nameInput.className.split(/\s+/)).not.toContain('w-32');
    expect(nameInput.className.split(/\s+/)).toContain('text-xs');
    expect(nameInput.className.split(/\s+/)).toContain('leading-4');
    expect(nameInput.className.split(/\s+/)).not.toContain('text-sm');
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeInTheDocument();
    expect(screen.getByTitle('Cancel')).toBeInTheDocument();
    const editButtons = screen.queryAllByRole('button', { name: 'Edit codesketch name' });
    expect(editButtons).toHaveLength(0);
  });

  it('compact title geometry: shrink-wrapped button with no separate pencil button', async () => {
    await openDraftEditor();
    const editButtons = screen.getAllByRole('button', { name: 'Edit codesketch name' });
    expect(editButtons).toHaveLength(1);
    const editButton = editButtons[0]!;
    expect(editButton.className).toContain('w-fit');
    expect(editButton.className).toContain('max-w-full');
    expect(editButton.className).toContain('self-start');
    expect(editButton.className).toContain('gap-1.5');
    const nameSpan = screen.getByText('Auth redesign');
    expect(nameSpan.className.split(/\s+/)).toContain('text-xs');
    expect(nameSpan.className.split(/\s+/)).toContain('leading-4');
    expect(nameSpan.className.split(/\s+/)).not.toContain('text-sm');
    expect(nameSpan.className.split(/\s+/)).not.toContain('flex-1');
    const pencilSlot = nameSpan.nextElementSibling;
    expect(pencilSlot).not.toBeNull();
    expect(editButton.contains(pencilSlot)).toBe(true);
    expect(pencilSlot?.querySelector('svg')).not.toBeNull();
  });

  it('renders a mixed-case stored name in its exact case in display and editing modes', async () => {
    await openDraftEditor('AuthRedesign v2');
    const nameSpan = screen.getByText('AuthRedesign v2');
    expect(nameSpan.textContent).toBe('AuthRedesign v2');
    expect(nameSpan.className.split(/\s+/)).toContain('normal-case');
    expect(nameSpan.className.split(/\s+/)).not.toContain('uppercase');
    expect(nameSpan.className.split(/\s+/)).toContain('tracking-wide');
    const nameInput = await startNameEdit();
    expect(nameInput.value).toBe('AuthRedesign v2');
    expect(nameInput.className.split(/\s+/)).toContain('normal-case');
    expect(nameInput.className.split(/\s+/)).toContain('placeholder:normal-case');
    expect(nameInput.className.split(/\s+/)).not.toContain('uppercase');
    expect(nameInput.className.split(/\s+/)).toContain('tracking-wide');
  });

  it('list header carries min-h-[48px] in the success state', async () => {
    seedDraft();
    renderDialog();
    const heading = await screen.findByText('Your codesketch drafts');
    expect(heading.parentElement!.className.split(/\s+/)).toContain('min-h-[48px]');
  });

  it('list attach sends the persisted draft to the parent and closes without opening the editor', async () => {
    seedDraft();
    const onAttach = vi.fn(() => true);
    const { onOpenChange } = renderDialog(onAttach);
    const attachButton = await screen.findByRole('button', { name: 'Attach to chat' });
    const actionNames = screen.getAllByRole('button').map((b) => b.textContent?.trim());
    expect(actionNames.indexOf('Attach to chat')).toBeLessThan(actionNames.indexOf('Open'));
    await userEvent.click(attachButton);
    expect(onAttach).toHaveBeenCalledTimes(1);
    expect(onAttach).toHaveBeenCalledWith({
      id: 'd1',
      name: 'Auth redesign',
      fileCount: 1,
      contentChars: 1,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('button', { name: 'Edit codesketch name' })).not.toBeInTheDocument();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('list attach refusal shows the shared refusal on the row, re-enables, and keeps focus', async () => {
    seedDraft();
    const onAttach = vi.fn(() => false);
    const { onOpenChange } = renderDialog(onAttach);
    const attachButton = await screen.findByRole('button', { name: 'Attach to chat' });
    await userEvent.click(attachButton);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This codesketch is already attached, or the attachment limit was reached.'
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(attachButton).toBeEnabled();
    expect(attachButton).toHaveFocus();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('zero-file row renders Attach disabled with Open still enabled', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Untitled codesketch', fileCount: 0, contentChars: 0, updatedAt: 1 },
    ];
    renderDialog();
    expect(await screen.findByRole('button', { name: 'Attach to chat' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeEnabled();
  });

  it('invalid stored name row renders Attach disabled with Open still enabled', async () => {
    mocks.drafts = [{ _id: 'd1', name: 'a/b', fileCount: 1, contentChars: 1, updatedAt: 1 }];
    renderDialog();
    expect(await screen.findByRole('button', { name: 'Attach to chat' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeEnabled();
  });

  it('copy busy row disables its own attach while a second ready row attach stays enabled', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 1, updatedAt: 1 },
      { _id: 'd2', name: 'Second sketch', fileCount: 2, contentChars: 3, updatedAt: 1 },
    ];
    let resolveCopy: (value: { draftId: string }) => void = () => {};
    mocks.copyDraft.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        })
    );
    renderDialog();
    await userEvent.click((await screen.findAllByRole('button', { name: 'Copy' }))[0]!);
    expect(await screen.findByRole('button', { name: 'Copying…' })).toBeInTheDocument();
    const attachButtons = screen.getAllByRole('button', { name: 'Attach to chat' });
    expect(attachButtons[0]).toBeDisabled();
    expect(attachButtons[1]).toBeEnabled();
    resolveCopy({ draftId: 'd-copy' });
  });

  it('attach in flight shows Attaching… on its row and disables attach on every row', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 1, updatedAt: 1 },
      { _id: 'd2', name: 'Second sketch', fileCount: 2, contentChars: 3, updatedAt: 1 },
    ];
    let capturedLabel: string | undefined;
    let capturedSecondDisabled: boolean | undefined;
    const onAttach = vi.fn(() => {
      capturedLabel = screen
        .getAllByRole('button', { name: /Attach to chat|Attaching…/ })[0]
        ?.textContent?.trim();
      capturedSecondDisabled = (
        screen.getAllByRole('button', { name: /Attach to chat|Attaching…/ })[1] as HTMLButtonElement
      )?.disabled;
      return true;
    });
    renderDialog(onAttach);
    await userEvent.click(
      await screen.findAllByRole('button', { name: 'Attach to chat' }).then((b) => b[0]!)
    );
    expect(capturedLabel).toBe('Attaching…');
    expect(capturedSecondDisabled).toBe(true);
  });

  it('Enter on the focused row attach button attaches the draft', async () => {
    seedDraft();
    const onAttach = vi.fn(() => true);
    renderDialog(onAttach);
    const attachButton = await screen.findByRole('button', { name: 'Attach to chat' });
    attachButton.focus();
    await userEvent.keyboard('{Enter}');
    expect(onAttach).toHaveBeenCalledWith({
      id: 'd1',
      name: 'Auth redesign',
      fileCount: 1,
      contentChars: 1,
    });
  });

  it('attach click that is refused does not open the editor', async () => {
    seedDraft();
    renderDialog(vi.fn(() => false));
    await userEvent.click(await screen.findByRole('button', { name: 'Attach to chat' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit codesketch name' })).not.toBeInTheDocument();
  });

  it('refusal shows on its row only, and a retry attach on that row succeeds and clears it', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 1, updatedAt: 1 },
      { _id: 'd2', name: 'Second sketch', fileCount: 2, contentChars: 3, updatedAt: 1 },
    ];
    let attachCalls = 0;
    const onAttach = vi.fn(() => {
      attachCalls += 1;
      return attachCalls > 1;
    });
    const { onOpenChange } = renderDialog(onAttach);
    const [firstAttach, secondAttach] = await screen.findAllByRole('button', {
      name: 'Attach to chat',
    });
    await userEvent.click(firstAttach!);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This codesketch is already attached, or the attachment limit was reached.'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.parentElement).toContainElement(firstAttach!);
    expect(alert.parentElement).not.toContainElement(secondAttach!);
    expect(firstAttach).toBeEnabled();
    expect(secondAttach).toBeEnabled();
    await userEvent.click(firstAttach!);
    expect(onAttach).toHaveBeenCalledTimes(2);
    expect(onAttach).toHaveBeenLastCalledWith({
      id: 'd1',
      name: 'Auth redesign',
      fileCount: 1,
      contentChars: 1,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('list attach trims the stored draft name in the payload', async () => {
    mocks.drafts = [
      { _id: 'd1', name: '  Auth redesign  ', fileCount: 1, contentChars: 1, updatedAt: 1 },
    ];
    const onAttach = vi.fn(() => true);
    renderDialog(onAttach);
    await userEvent.click(await screen.findByRole('button', { name: 'Attach to chat' }));
    expect(onAttach).toHaveBeenCalledWith({
      id: 'd1',
      name: 'Auth redesign',
      fileCount: 1,
      contentChars: 1,
    });
  });

  it('draft with a file but zero content chars can still attach', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Empty file sketch', fileCount: 1, contentChars: 0, updatedAt: 1 },
    ];
    const onAttach = vi.fn(() => true);
    const { onOpenChange } = renderDialog(onAttach);
    const attachButton = await screen.findByRole('button', { name: 'Attach to chat' });
    expect(attachButton).toBeEnabled();
    await userEvent.click(attachButton);
    expect(onAttach).toHaveBeenCalledWith({
      id: 'd1',
      name: 'Empty file sketch',
      fileCount: 1,
      contentChars: 0,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('header is min-h-[48px] and the title column is centred in display mode', async () => {
    await openDraftEditor();
    const editButton = screen.getByRole('button', { name: 'Edit codesketch name' });
    const header = findEditorHeader(editButton);
    expect(header.className.split(/\s+/)).toContain('min-h-[48px]');
    const column = editButton.parentElement;
    expect(column).not.toBeNull();
    expect(column!.className.split(/\s+/)).toContain('relative');
    expect(column!.className.split(/\s+/)).not.toContain('pt-4');
    expect(column!.querySelector('span[aria-hidden="true"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('header still contains min-h-[48px] with the invalid error floating out of flow', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    const header = findEditorHeader(nameInput);
    expect(header.className.split(/\s+/)).toContain('min-h-[48px]');
    expectFloatingNameError(screen.getByRole('alert'));
  });

  it('regression: title has no in-flow reserved slot and the name error floats out of flow', async () => {
    const editButton = await openDraftEditor();
    const header = findEditorHeader(editButton);
    const column = editButton.parentElement!;
    // No-error state: no reserved in-flow slot pushes the title off the row centre line.
    expect(column.querySelector('span[aria-hidden="true"]')).toBeNull();
    expect(column.className.split(/\s+/)).toContain('relative');
    expect(header.className.split(/\s+/)).toContain('min-h-[48px]');
    // Error state: the alert paints out of flow relative to the title anchor.
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '   ' } });
    const alert = await screen.findByRole('alert');
    expect(alert.parentElement).toBe(column);
    expectFloatingNameError(alert);
  });

  it('longest name error floats at column width with wrapping classes', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'a/b' } });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('That name has characters a codesketch name cannot use.');
    expectFloatingNameError(alert);
  });

  it('Enter on the focused title button starts editing with the caret at the end', async () => {
    await openDraftEditor();
    const editButton = screen.getByRole('button', { name: 'Edit codesketch name' });
    expect(editButton.className).toContain('cursor-pointer');
    editButton.focus();
    await userEvent.keyboard('{Enter}');
    const nameInput = (await screen.findByLabelText('codesketch name')) as HTMLInputElement;
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.selectionStart).toBe('Auth redesign'.length);
    expect(nameInput.selectionEnd).toBe('Auth redesign'.length);
  });

  it('an invalid rename keeps the focused input, then a valid rename saves and refocuses the title button', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    expect(document.activeElement).toBe(nameInput);
    fireEvent.change(nameInput, { target: { value: 'Fixed name' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByText('Fixed name')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toHaveFocus()
    );
  });

  it('disables the name input and action buttons while the save flush is pending', async () => {
    let resolveWrite: (value: {
      updatedAt: number;
      fileCount: number;
      contentChars: number;
    }) => void = () => {};
    mocks.writeDraft.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve;
        })
    );
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Pending name' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    await waitFor(() => expect(nameInput.disabled).toBe(true));
    expect((screen.getByTitle('Save name') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTitle('Cancel') as HTMLButtonElement).disabled).toBe(true);
    resolveWrite({ updatedAt: 2, fileCount: 1, contentChars: 1 });
    expect(await screen.findByText('Pending name')).toBeInTheDocument();
  });

  it('shows the save word at most once on the mobile file screen', async () => {
    await openDraftEditor();
    const fileButtons = screen.getAllByRole('button', { name: /a\.ts/ });
    await userEvent.click(fileButtons[0]!);
    expect(await screen.findAllByLabelText('Edit a.ts')).not.toHaveLength(0);
    expect(screen.queryAllByText('Saved').length).toBeLessThanOrEqual(1);
  });

  it('loading body has no interactive control and mirrors the pane layout', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 1, updatedAt: 1 },
    ];
    mocks.draftById['d1'] = undefined;
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const loading = await screen.findByLabelText('Loading draft');
    expect(loading.className).toContain('lg:grid');
    expect(loading.className).toContain('lg:grid-cols-[17rem_minmax(0,1fr)]');
    expect(loading.querySelectorAll('button')).toHaveLength(0);
    expect(loading.querySelectorAll('input, textarea')).toHaveLength(0);
  });

  it('Enter commits the trimmed name through the draft save path and closes editing', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '  Renamed sketch  ' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    await waitFor(() =>
      expect(mocks.writeDraft).toHaveBeenCalledWith(
        expect.objectContaining({ draftId: 'd1', name: 'Renamed sketch' })
      )
    );
    expect(await screen.findByText('Renamed sketch')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('Escape cancels without saving and restores the display title', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Discarded name' } });
    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toHaveFocus();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('the save button commits the edited name', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Saved by button' } });
    await userEvent.click(screen.getByTitle('Save name'));
    await waitFor(() =>
      expect(mocks.writeDraft).toHaveBeenCalledWith(
        expect.objectContaining({ draftId: 'd1', name: 'Saved by button' })
      )
    );
    expect(await screen.findByText('Saved by button')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('the cancel button discards the edited name without saving', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Discarded name' } });
    await userEvent.click(screen.getByTitle('Cancel'));
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('an invalid name keeps editing open with an inline error and does not commit', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    expect(screen.getByLabelText('codesketch name')).toBeInTheDocument();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
    // The committed draft name is untouched, so attach gating stays honest.
    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('clearing the name shows the error at once with Save disabled, and a valid keystroke clears it', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeEnabled();
    expect(nameInput.hasAttribute('maxlength')).toBe(false);
    fireEvent.change(nameInput, { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    expect(screen.getByTitle('Save name')).toBeDisabled();
    expect(screen.getByTitle('Cancel')).toBeEnabled();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
    fireEvent.change(nameInput, { target: { value: 'x' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeEnabled();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('a 65th character shows the over-length error at once without saving', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'a'.repeat(65) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Use 64 characters or fewer.');
    expect(screen.getByTitle('Save name')).toBeDisabled();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('a rejected character shows the invalid-characters error at once without saving', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'bad/name' } });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That name has characters a codesketch name cannot use.'
    );
    expect(screen.getByTitle('Save name')).toBeDisabled();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('Enter while invalid commits nothing, and keeps the textbox mounted and focused', async () => {
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(screen.getByLabelText('codesketch name')).toBeInTheDocument();
    expect(document.activeElement).toBe(nameInput);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a codesketch name.');
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('an invalid stored name shows its error immediately with Save disabled', async () => {
    await openDraftEditor('bad/name');
    const nameInput = await startNameEdit();
    expect(nameInput.value).toBe('bad/name');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That name has characters a codesketch name cannot use.'
    );
    expect(screen.getByTitle('Save name')).toBeDisabled();
    expect(screen.getByTitle('Cancel')).toBeEnabled();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
  });

  it('a failed flush shows with Save enabled, typing clears it without auto-retry, and explicit retry saves', async () => {
    mocks.writeDraft.mockRejectedValueOnce(new Error('save failed'));
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Retry name' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByText('Could not save the new name. Try again.')).toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeEnabled();
    expect(mocks.writeDraft).toHaveBeenCalledTimes(1);
    fireEvent.change(nameInput, { target: { value: '' } });
    expect(screen.getByText('Enter a codesketch name.')).toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeDisabled();
    fireEvent.change(nameInput, { target: { value: 'Retry namex' } });
    expect(screen.queryByText('Could not save the new name. Try again.')).not.toBeInTheDocument();
    expect(screen.getByTitle('Save name')).toBeEnabled();
    expect(mocks.writeDraft).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTitle('Save name'));
    expect(await screen.findByText('Retry namex')).toBeInTheDocument();
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
  });

  it('a rename shows in the draft list after reopening through the mocked save', async () => {
    mocks.writeDraft.mockImplementation(async (args: { name: string }) => {
      const stored = mocks.draftById['d1'];
      if (stored) stored.name = args.name;
      const row = mocks.drafts?.find((r) => r._id === 'd1');
      if (row) row.name = args.name;
      return { updatedAt: 2, fileCount: 1, contentChars: 1 };
    });
    await openDraftEditor();
    const nameInput = await startNameEdit();
    fireEvent.change(nameInput, { target: { value: 'Renamed sketch' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(await screen.findByText('Renamed sketch')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    expect(await screen.findByText('Renamed sketch')).toBeInTheDocument();
    expect(screen.queryByText('Auth redesign')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Renamed sketch')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit codesketch name' })).toBeInTheDocument();
  });

  it('opens an existing draft from the list', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 2, contentChars: 42, updatedAt: 1 },
    ];
    mocks.draftById['d1'] = {
      _id: 'd1',
      name: 'Auth redesign',
      entries: [
        { kind: 'file', path: 'src/auth/login.ts', content: "import { x } from './se';" },
        { kind: 'file', path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
      ],
      fileCount: 2,
      contentChars: 42,
      updatedAt: 1,
    };
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Auth redesign')).toBeInTheDocument();
    const nameInput = await startNameEdit();
    expect(nameInput.value).toBe('Auth redesign');
    fireEvent.keyDown(nameInput, { key: 'Escape' });
    expect(await screen.findByLabelText(/Edit src\/auth\/login\.ts/)).toBeInTheDocument();
  });

  it('one Escape in the editor dismisses the dialog and no popup appears', async () => {
    seedMainDraft();
    let resolveWrite: (value: WriteDraftResult) => void = () => {};
    const writePromise = new Promise<WriteDraftResult>((resolve) => {
      resolveWrite = resolve;
    });
    mocks.writeDraft.mockImplementation(() => writePromise);
    const { onOpenChange } = renderDialog();
    const textarea = await openMainFile();
    await userEvent.type(textarea, "import {{ x } from './se");
    expect(textarea.value).toBe("import { x } from './se'");
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.getAllByLabelText('Edit main.ts').length).toBeGreaterThan(0);
    expect(onOpenChange).not.toHaveBeenCalled();
    resolveWrite({ updatedAt: 2, fileCount: 1, contentChars: 3 });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('Escape in the name input cancels only the rename and a second Escape dismisses the dialog', async () => {
    seedMainDraft();
    const { onOpenChange } = renderDialog();
    await openMainFile();
    const nameInput = await startNameEdit();
    expect(document.activeElement).toBe(nameInput);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('codesketch name')).not.toBeInTheDocument();
    expect(screen.getByText('Auth redesign')).toBeInTheDocument();
    expect(mocks.writeDraft).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText('Edit main.ts').length).toBeGreaterThan(0);
    expect(onOpenChange).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
