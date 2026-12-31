import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CREATE_FAILED_COPY, NEW_EPHEMERAL_CHATROOM_DIALOG } from './ephemeralCopy';
import { NewEphemeralChatroomDialog } from './NewEphemeralChatroomDialog';
import type {
  CreateEphemeralChatroomArgs,
  CreateEphemeralChatroomResponse,
} from './useCreateEphemeralChatroom';
import { CommandDialogProvider } from '../../context/CommandDialogContext';
import {
  getActiveContextManagedDialog,
  openContextManagedDialog,
  resetContextManagedDialogsForTests,
} from '../../context/contextManagedDialogsController';
import type { useWorkspaceFileUpload } from '../../workspace/hooks/useWorkspaceFileUpload';

const PARENT_ID = 'parent-1' as Id<'chatroom_rooms'>;
const CHILD_ID = 'child-1' as Id<'chatroom_rooms'>;
const CURRENT_EPHEMERAL_ID = 'ephemeral-1' as Id<'chatroom_rooms'>;
const MAIN_PARENT_ID = 'main-1' as Id<'chatroom_rooms'>;

type Create = (args: CreateEphemeralChatroomArgs) => Promise<CreateEphemeralChatroomResponse>;
type UploadFile = ReturnType<typeof useWorkspaceFileUpload>['uploadFile'];

const mocks = vi.hoisted(() => ({
  create: vi.fn<Create>(),
  uploadFile: vi.fn<UploadFile>(),
  push: vi.fn(),
  uploadArgs: [] as { machineId: string | null; workingDir: string | null }[],
  eligibilityQueryArgs: [] as unknown[],
  isDesktop: true,
  keyboardInsetPx: 0,
  // Every test sets the eligibility it needs in `beforeEach`.
  eligibility: {} as EphemeralEligibility,
}));

const ELIGIBLE: EphemeralEligibility = {
  eligible: true,
  parentChatroomId: PARENT_ID,
  targetHostId: 'host-1',
  sourceMachineId: 'machine-1',
  sourceWorkingDir: '/repo',
};

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getEphemeralEligibility: { name: 'getEphemeralEligibility' },
      createEphemeralChatroom: { name: 'createEphemeralChatroom' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (_ref: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    mocks.eligibilityQueryArgs.push(args);
    return mocks.eligibility;
  },
  useSessionMutation: () => mocks.create,
}));

vi.mock('../../workspace/hooks/useWorkspaceFileUpload', () => ({
  useWorkspaceFileUpload: (args: { machineId: string | null; workingDir: string | null }) => {
    mocks.uploadArgs.push(args);
    return { uploadFile: mocks.uploadFile };
  },
}));

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => mocks.isDesktop }));

vi.mock('@/hooks/useMobileKeyboard', () => ({
  useVisualViewportKeyboardInset: () => mocks.keyboardInsetPx,
  useVisualViewportOffsetTop: () => 0,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app/chatroom',
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock('../composer/SketchDialog', () => ({
  SketchDialog: ({ open, onSave }: { open: boolean; onSave: (file: File) => void }) =>
    open ? (
      <button
        type="button"
        onClick={() =>
          onSave(new File(['png'], 'sketch-20260101-120000.png', { type: 'image/png' }))
        }
      >
        Save sketch
      </button>
    ) : null,
}));

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderOpenDialog(
  options: { onAfterClose?: () => void; parentChatroomId?: Id<'chatroom_rooms'> } = {}
) {
  const onAfterClose = options.onAfterClose ?? vi.fn();
  openContextManagedDialog('new-ephemeral-chatroom');
  const view = render(
    <CommandDialogProvider>
      <NewEphemeralChatroomDialog
        parentChatroomId={options.parentChatroomId ?? PARENT_ID}
        onAfterClose={onAfterClose}
      />
    </CommandDialogProvider>
  );
  return { onAfterClose, ...view };
}

function getTextarea(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: 'First message' }) as HTMLTextAreaElement;
}

function getBackdrop(): HTMLElement {
  const backdrop = document.querySelector<HTMLElement>('[role="presentation"]');
  if (!backdrop) throw new Error('Backdrop not found');
  return backdrop;
}

function getFileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('File input not found');
  return input;
}

function pickFile(name: string, type = 'text/plain') {
  const file = new File(['content'], name, { type });
  const input = getFileInput();
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
  return file;
}

function pasteFile(name: string, type = 'image/png') {
  const file = new File(['paste'], name, { type });
  fireEvent.paste(getTextarea(), {
    clipboardData: {
      items: [{ kind: 'file', type, getAsFile: () => file }],
      files: [],
    },
  });
  return file;
}

function dropFile(name: string) {
  const file = new File(['drop'], name, { type: 'text/plain' });
  const panel = document.querySelector<HTMLElement>('[data-slot="fixed-modal-content"]');
  if (!panel) throw new Error('Dialog panel not found');
  fireEvent.drop(panel, {
    dataTransfer: { types: ['Files'], files: [file], dropEffect: 'copy' },
  });
  return file;
}

describe('NewEphemeralChatroomDialog', () => {
  beforeEach(() => {
    resetContextManagedDialogsForTests();
    mocks.isDesktop = true;
    mocks.keyboardInsetPx = 0;
    mocks.eligibility = ELIGIBLE;
    mocks.uploadArgs.length = 0;
    mocks.eligibilityQueryArgs.length = 0;
    mocks.create.mockReset();
    mocks.create.mockResolvedValue({ chatroomId: CHILD_ID });
    mocks.push.mockReset();
    mocks.uploadFile.mockReset();
    mocks.uploadFile.mockResolvedValue(undefined);
  });

  it('uses the resolved main parent workspace when opened inside an ephemeral chatroom', async () => {
    const user = userEvent.setup();
    mocks.eligibility = {
      eligible: true,
      parentChatroomId: MAIN_PARENT_ID,
      targetHostId: 'host-1',
      sourceMachineId: 'main-machine',
      sourceWorkingDir: '/main-repo',
    };

    const { onAfterClose } = renderOpenDialog({ parentChatroomId: CURRENT_EPHEMERAL_ID });

    expect(mocks.eligibilityQueryArgs.at(-1)).toEqual({ parentChatroomId: CURRENT_EPHEMERAL_ID });
    expect(mocks.uploadArgs.at(-1)).toEqual({
      machineId: 'main-machine',
      workingDir: '/main-repo',
    });

    pickFile('notes.txt');
    await screen.findByText('Upload complete');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const args = mocks.create.mock.calls[0]?.[0];
    expect(args).toMatchObject({ parentChatroomId: CURRENT_EPHEMERAL_ID });
    expect(args?.firstMessage).toContain('notes.txt');
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it('opens the new child when an empty create runs inside an ephemeral chatroom', async () => {
    const user = userEvent.setup();
    const { onAfterClose } = renderOpenDialog({ parentChatroomId: CURRENT_EPHEMERAL_ID });

    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0]?.[0]).toEqual({
      parentChatroomId: CURRENT_EPHEMERAL_ID,
      idempotencyKey: expect.any(String),
    });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it('focuses the message textarea as soon as the dialog opens', () => {
    renderOpenDialog();

    const textarea = getTextarea();
    expect(textarea).toHaveFocus();
    expect(textarea).toHaveAttribute('placeholder', NEW_EPHEMERAL_CHATROOM_DIALOG.placeholder);

    const title = screen.getByRole('heading', { name: NEW_EPHEMERAL_CHATROOM_DIALOG.title });
    expect(title).toHaveTextContent('New Ephemeral Chatroom');
    expect(title).toHaveClass('uppercase');

    expect(screen.getByText(NEW_EPHEMERAL_CHATROOM_DIALOG.emptyNote)).toHaveClass(
      'text-chatroom-text-muted'
    );
  });

  it('does not let the modal body flex column shrink the textarea wrapper', () => {
    renderOpenDialog();

    const textarea = getTextarea();
    // The body is a scrollable flex column. A shrinkable wrapper is clipped
    // below the textarea height once the textarea reaches its 160px cap, so
    // wheel and touchpad scrolling over the clipped part never reach it.
    expect(textarea.parentElement).toHaveClass('shrink-0');
    expect(textarea.parentElement).toHaveClass('overflow-hidden');
    expect(textarea).toHaveClass('overflow-y-auto');
  });

  it('keeps tab focus inside the dialog', async () => {
    const user = userEvent.setup();
    renderOpenDialog();

    screen.getByRole('button', { name: 'Cancel' }).focus();
    await user.tab();

    await waitFor(() => {
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    });
  });

  it('shows the no-workspace attach error inside the body and dismisses it', async () => {
    const user = userEvent.setup();
    mocks.eligibility = {
      eligible: false,
      reason: 'workspace-missing',
      parentChatroomId: PARENT_ID,
    };
    renderOpenDialog();

    pickFile('notes.txt');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Connect a workspace to attach files');
    expect(document.querySelector('[data-slot="fixed-modal-body"]')?.contains(alert)).toBe(true);
    expect(mocks.uploadFile).not.toHaveBeenCalled();
    expect(getTextarea()).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('applies the desktop panel geometry and lifts the footer by the mobile keyboard inset', async () => {
    const user = userEvent.setup();
    renderOpenDialog();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('max-w-xl');
    expect(dialog).toHaveClass('sm:h-[340px]');
    expect(document.querySelector('[data-slot="fixed-modal-header"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="fixed-modal-body"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(getActiveContextManagedDialog()).toBeNull());

    mocks.isDesktop = false;
    mocks.keyboardInsetPx = 300;
    act(() => openContextManagedDialog('new-ephemeral-chatroom'));

    const content = document.querySelector<HTMLElement>('[data-slot="fixed-modal-content"]');
    expect(content).not.toBeNull();
    expect(content?.style.paddingBottom).toBe('300px');
  });

  it('closes on Cmd+Enter and sends the trimmed text as firstMessage', async () => {
    const user = userEvent.setup();
    const { onAfterClose } = renderOpenDialog();

    await user.type(getTextarea(), '  Review the diff  ');
    await user.keyboard('{Meta>}{Enter}{/Meta}');

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const args = mocks.create.mock.calls[0]?.[0];
    expect(args).toEqual({
      parentChatroomId: PARENT_ID,
      idempotencyKey: expect.any(String),
      firstMessage: 'Review the diff',
    });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
    expect(getActiveContextManagedDialog()).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
  });

  it('creates with no firstMessage and opens the new child when the text is empty', async () => {
    const user = userEvent.setup();
    const { onAfterClose } = renderOpenDialog();

    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const args = mocks.create.mock.calls[0]?.[0];
    expect(args).toEqual({ parentChatroomId: PARENT_ID, idempotencyKey: expect.any(String) });
    expect(args).not.toHaveProperty('firstMessage');
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(getActiveContextManagedDialog()).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it('creates with no firstMessage and opens the new child when the text is only whitespace', async () => {
    const user = userEvent.setup();
    renderOpenDialog();

    await user.type(getTextarea(), '   ');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const args = mocks.create.mock.calls[0]?.[0];
    expect(args).toEqual({ parentChatroomId: PARENT_ID, idempotencyKey: expect.any(String) });
    expect(args).not.toHaveProperty('firstMessage');
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
  });

  it('locks every control and ignores close requests while a create is in flight', async () => {
    const user = userEvent.setup();
    const pending = deferred<CreateEphemeralChatroomResponse>();
    mocks.create.mockImplementation(() => pending.promise);
    const { onAfterClose } = renderOpenDialog();

    const textarea = getTextarea();
    await user.type(textarea, 'Hello');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    const submit = screen.getByRole('button', { name: 'Creating...' });
    expect(submit).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    const attach = screen.getByRole('button', { name: 'Add attachment' });
    expect(attach).toBeDisabled();
    expect(attach).toHaveClass('disabled:opacity-50');
    expect(textarea).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(getBackdrop());
    expect(getActiveContextManagedDialog()).toBe('new-ephemeral-chatroom');
    expect(getTextarea()).toBeInTheDocument();

    await user.keyboard('x');
    expect(textarea).toHaveValue('Hello');

    fireEvent.click(submit);
    expect(mocks.create).toHaveBeenCalledTimes(1);

    await user.tab();
    await user.keyboard('{Enter}');
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(getActiveContextManagedDialog()).toBe('new-ephemeral-chatroom');

    await act(async () => {
      pending.resolve({ chatroomId: CHILD_ID });
    });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
  });

  it('stays locked when a second submit runs before the first create settles', async () => {
    const user = userEvent.setup();
    const pending = deferred<CreateEphemeralChatroomResponse>();
    mocks.create.mockImplementation(() => pending.promise);
    const { onAfterClose } = renderOpenDialog();

    const textarea = getTextarea();
    await user.type(textarea, 'Hello');
    const submit = screen.getByRole('button', { name: 'Create Chatroom' });

    // Both entry points run before React commits the busy state.
    await act(async () => {
      submit.click();
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });

    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(getTextarea()).toBeDisabled();
    expect(onAfterClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ chatroomId: CHILD_ID });
    });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it('shows one inline error on failure, keeps the text, and retries with a new key', async () => {
    const user = userEvent.setup();
    mocks.create
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ chatroomId: CHILD_ID });
    const { onAfterClose } = renderOpenDialog();

    const textarea = getTextarea();
    await user.type(textarea, 'Try me');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    expect(await screen.findByText(CREATE_FAILED_COPY)).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(getTextarea()).toHaveValue('Try me');
    expect(getActiveContextManagedDialog()).toBe('new-ephemeral-chatroom');

    const submit = screen.getByRole('button', { name: 'Create Chatroom' });
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    const firstKey = mocks.create.mock.calls[0]?.[0].idempotencyKey;
    const secondKey = mocks.create.mock.calls[1]?.[0].idempotencyKey;
    expect(secondKey).not.toBe(firstKey);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'Escape', 'Close', 'backdrop'] as const)(
    'discards the text and the uploads on %s',
    async (path) => {
      const user = userEvent.setup();
      renderOpenDialog();

      const textarea = getTextarea();
      await user.type(textarea, 'draft text');
      pickFile('notes.txt');
      await screen.findByText('Upload complete');
      expect(textarea.value).toContain('notes.txt');

      if (path === 'Cancel') {
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
      } else if (path === 'Escape') {
        fireEvent.keyDown(window, { key: 'Escape' });
      } else if (path === 'Close') {
        await user.click(screen.getByRole('button', { name: 'Close' }));
      } else {
        await user.click(getBackdrop());
      }

      await waitFor(() => expect(getActiveContextManagedDialog()).toBeNull());
      expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();

      act(() => openContextManagedDialog('new-ephemeral-chatroom'));
      expect(getTextarea()).toHaveValue('');
      expect(document.querySelectorAll('[data-testid^="upload-job-"]')).toHaveLength(0);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );

  it('inserts a picked file reference and blocks submit until the upload completes', async () => {
    const user = userEvent.setup();
    const upload = deferred<void>();
    mocks.uploadFile.mockImplementation(() => upload.promise);
    const { onAfterClose } = renderOpenDialog();

    const textarea = getTextarea();
    await user.type(textarea, 'Review');

    await user.click(screen.getByRole('button', { name: 'Add attachment' }));
    await user.click(screen.getByText('File'));

    const file = pickFile('diff.ts');
    const submit = screen.getByRole('button', { name: 'Create Chatroom' });
    expect(submit).toBeDisabled();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
    const uploadPath = mocks.uploadFile.mock.calls[0]?.[0];
    expect(uploadPath).toContain('.chatroom/downloads/attachments/files/');
    expect(mocks.uploadFile.mock.calls[0]?.[1]).toBe(file);
    expect(mocks.uploadFile.mock.calls[0]?.[3]).toEqual({ uploadKind: 'chatAttachment' });
    expect(textarea.value).toContain(uploadPath);
    expect(textarea.value).toContain('Review');

    await act(async () => {
      upload.resolve();
    });
    await screen.findByText('Upload complete');
    await waitFor(() => expect(submit).toBeEnabled());

    await user.click(submit);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const args = mocks.create.mock.calls[0]?.[0];
    expect(args?.firstMessage).toContain('Review');
    expect(args?.firstMessage).toContain(uploadPath);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(onAfterClose).not.toHaveBeenCalled();
  });

  it('removes the reference text when a failed upload row is dismissed', async () => {
    const user = userEvent.setup();
    mocks.uploadFile.mockRejectedValue(new Error('Permission denied'));
    renderOpenDialog();

    const textarea = getTextarea();
    pickFile('blocked.txt');

    expect(await screen.findByText('Permission denied')).toBeInTheDocument();
    expect(screen.getByText('Upload failed')).toBeInTheDocument();
    const reference = mocks.uploadFile.mock.calls[0]?.[0];
    expect(textarea.value).toContain(reference);
    expect(screen.getByRole('button', { name: 'Create Chatroom' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(textarea.value).not.toContain(reference);
    expect(screen.queryByText('Upload failed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create Chatroom' })).toBeEnabled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('attaches a pasted file and a dropped file on the panel', async () => {
    renderOpenDialog();

    pasteFile('pasted.png', 'image/png');
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(1));

    dropFile('dropped.txt');
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(2));

    const textarea = getTextarea();
    expect(textarea.value).toContain('pasted.png');
    expect(textarea.value).toContain('dropped.txt');
    expect(mocks.uploadFile.mock.calls[0]?.[3]).toEqual({ uploadKind: 'chatAttachment' });
    expect(mocks.uploadFile.mock.calls[1]?.[3]).toEqual({ uploadKind: 'chatAttachment' });
  });

  it('attaches a sketch image from the Sketch row', async () => {
    const user = userEvent.setup();
    renderOpenDialog();

    await user.click(screen.getByRole('button', { name: 'Add attachment' }));
    await user.click(screen.getByText('Sketch'));
    await user.click(screen.getByRole('button', { name: 'Save sketch' }));

    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledTimes(1));
    expect(getTextarea().value).toContain('sketch-20260101-120000.png');
    expect(mocks.uploadFile.mock.calls[0]?.[3]).toEqual({ uploadKind: 'chatAttachment' });
  });

  it.each([
    ['a text prompt', 'Review the diff'],
    ['an empty prompt', ''],
  ] as const)('pushes one child route for %s', async (_label, text) => {
    const user = userEvent.setup();
    const { onAfterClose } = renderOpenDialog();

    if (text) await user.type(getTextarea(), text);
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
    expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1');
    expect(onAfterClose).not.toHaveBeenCalled();
    expect(getActiveContextManagedDialog()).toBeNull();
  });

  it.each(['Cancel', 'Escape', 'Close', 'backdrop'] as const)(
    'calls onAfterClose once and never pushes on %s',
    async (path) => {
      const user = userEvent.setup();
      const { onAfterClose } = renderOpenDialog();

      if (path === 'Cancel') {
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
      } else if (path === 'Escape') {
        fireEvent.keyDown(window, { key: 'Escape' });
      } else if (path === 'Close') {
        await user.click(screen.getByRole('button', { name: 'Close' }));
      } else {
        await user.click(getBackdrop());
      }

      await waitFor(() => expect(getActiveContextManagedDialog()).toBeNull());
      expect(onAfterClose).toHaveBeenCalledTimes(1);
      expect(mocks.push).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );

  it('shows the retry error and keeps the dialog open when create fails', async () => {
    const user = userEvent.setup();
    mocks.create.mockRejectedValueOnce(new Error('offline'));
    renderOpenDialog();

    await user.type(getTextarea(), 'Try me');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    const feedback = await screen.findByTestId('new-ephemeral-create-feedback');
    expect(feedback).toHaveAttribute('role', 'alert');
    expect(feedback).toHaveTextContent(CREATE_FAILED_COPY);
    expect(getActiveContextManagedDialog()).toBe('new-ephemeral-chatroom');
    expect(screen.getByRole('button', { name: 'Create Chatroom' })).toBeEnabled();
  });

  it('clears the create-failed error on the next edit', async () => {
    const user = userEvent.setup();
    mocks.create.mockRejectedValueOnce(new Error('offline'));
    renderOpenDialog();

    await user.type(getTextarea(), 'Try me');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));
    expect(await screen.findByText(CREATE_FAILED_COPY)).toBeInTheDocument();

    await user.type(getTextarea(), ' more');

    expect(screen.queryByText(CREATE_FAILED_COPY)).toBeNull();
  });

  it('calls onAfterClose on cancel and opens the new child on an empty create', async () => {
    const user = userEvent.setup();
    const onAfterClose = vi.fn();
    renderOpenDialog({ onAfterClose });

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(getActiveContextManagedDialog()).toBeNull());
    expect(onAfterClose).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();

    act(() => openContextManagedDialog('new-ephemeral-chatroom'));
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=child-1'));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(onAfterClose).toHaveBeenCalledTimes(1);
    expect(getActiveContextManagedDialog()).toBeNull();
  });
});
