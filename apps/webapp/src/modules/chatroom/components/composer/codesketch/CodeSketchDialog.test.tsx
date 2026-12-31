import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function emptyDraft(id: string, name = 'Untitled Codesketch'): DraftData {
  return { _id: id, name, entries: [], fileCount: 0, contentChars: 0, updatedAt: 1 };
}

function renderDialog(onAttach = vi.fn(() => true)) {
  const onOpenChange = vi.fn();
  const utils = render(<CodeSketchDialog open onOpenChange={onOpenChange} onAttach={onAttach} />);
  return { ...utils, onOpenChange, onAttach };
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
    expect(await screen.findByText('No Codesketch drafts yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New sketch/ })).toBeInTheDocument();
  });

  it('shows draft list load error with retry', async () => {
    mocks.listError = true;
    renderDialog();
    expect(await screen.findByText('Could not load your Codesketch drafts.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });

  it('creates a sketch, creates a file, attaches without sending', async () => {
    const { onAttach, onOpenChange } = renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /New sketch/ }));
    // Editor opens for d1
    const nameInput = await screen.findByLabelText('Sketch name');
    expect(nameInput).toBeInTheDocument();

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

    expect(await screen.findByLabelText('Edit auth.ts')).toBeInTheDocument();

    const attachButtons = screen.getAllByRole('button', { name: 'Attach to chat' });
    await userEvent.click(attachButtons[0]!);
    await waitFor(() => expect(onAttach).toHaveBeenCalled());
    expect(onAttach).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1', fileCount: 1 }));
    expect(mocks.writeDraft).toHaveBeenCalled();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('shows save error and keeps local text', async () => {
    mocks.writeDraft.mockRejectedValue(new Error('network down'));
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /New sketch/ }));
    await screen.findByLabelText('Sketch name');
    const newFileButtons = await screen.findAllByRole('button', { name: /New file/ });
    await userEvent.click(newFileButtons[0]!);
    const createInput = await screen.findByLabelText('New file name');
    fireEvent.keyDown(createInput, { key: 'Enter' });
    const editor = await screen.findByLabelText('Edit untitled.ts');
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
    await userEvent.click(await screen.findByRole('button', { name: /New sketch/ }));
    expect(await screen.findByLabelText('Sketch name')).toBeInTheDocument();

    rerender(
      <CodeSketchDialog open={false} onOpenChange={onOpenChange} onAttach={vi.fn(() => true)} />
    );
    rerender(<CodeSketchDialog open onOpenChange={onOpenChange} onAttach={vi.fn(() => true)} />);

    expect(await screen.findByText('Your Codesketch drafts')).toBeInTheDocument();
    expect(screen.queryByLabelText('Sketch name')).not.toBeInTheDocument();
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
    expect(await screen.findByLabelText('Sketch name')).toBeInTheDocument();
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
    expect(screen.queryByLabelText('Sketch name')).not.toBeInTheDocument();
  });

  it('Delete asks for confirmation without opening the row draft', async () => {
    mocks.drafts = [
      { _id: 'd1', name: 'Auth redesign', fileCount: 1, contentChars: 42, updatedAt: 1 },
    ];
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete draft "Auth redesign"?')).toBeInTheDocument();
    expect(screen.queryByLabelText('Sketch name')).not.toBeInTheDocument();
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
    expect(await screen.findByText('Your Codesketch drafts')).toBeInTheDocument();
    expect(screen.queryByLabelText('Sketch name')).not.toBeInTheDocument();
  });

  it('renames from the sketch-name input through the draft save path', async () => {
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
    const nameInput = await screen.findByLabelText('Sketch name');
    const affordance = nameInput.parentElement;
    expect(affordance?.className).toContain('hover:border-chatroom-border');
    expect(affordance?.className).toContain('focus-within:border-chatroom-border');
    expect(affordance?.querySelector('svg')).not.toBeNull();

    fireEvent.change(nameInput, { target: { value: '' } });
    expect(
      await screen.findByText('Enter a sketch name before you attach this sketch.')
    ).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('button', { name: 'Attach to chat' })
        .every((b) => (b as HTMLButtonElement).disabled)
    ).toBe(true);

    fireEvent.change(nameInput, { target: { value: 'Renamed sketch' } });
    await waitFor(
      () =>
        expect(mocks.writeDraft).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'Renamed sketch' })
        ),
      { timeout: 3000 }
    );
  }, 8000);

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
    const nameInput = await screen.findByLabelText('Sketch name');
    expect((nameInput as HTMLInputElement).value).toBe('Auth redesign');
    expect(await screen.findByLabelText(/Edit src\/auth\/login\.ts/)).toBeInTheDocument();
  });
});
