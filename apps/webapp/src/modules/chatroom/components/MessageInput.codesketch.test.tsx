import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachmentsProvider } from '../attachments';
import { MessageInput } from './MessageInput';

const mocks = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue('message-id'),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.send,
  useSessionQuery: () => undefined,
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: { sendMessage: 'messages:sendMessage' },
    workspaceFiles: {
      generateWorkspaceFileUploadUrl: 'workspaceFiles:generateWorkspaceFileUploadUrl',
      requestFileWrite: 'workspaceFiles:requestFileWrite',
      discardUnattachedWorkspaceUpload: 'workspaceFiles:discardUnattachedWorkspaceUpload',
    },
    codesketches: {
      createDraft: 'codesketches:createDraft',
      getDraft: 'codesketches:getDraft',
      listDrafts: 'codesketches:listDrafts',
      writeDraft: 'codesketches:writeDraft',
      copyDraft: 'codesketches:copyDraft',
      deleteDraft: 'codesketches:deleteDraft',
    },
  },
}));
// Stub the editor dialog: the dialog itself is covered by CodeSketchDialog.test.
// This test proves picker -> attach -> chip -> send wiring in MessageInput.
vi.mock('./composer/codesketch/CodeSketchDialog', () => ({
  CodeSketchDialog: ({
    open,
    onAttach,
  }: {
    open: boolean;
    onAttach: (d: { id: string; name: string; fileCount: number; contentChars: number }) => boolean;
  }) =>
    open ? (
      <button
        type="button"
        onClick={() =>
          onAttach({ id: 'draft-1', name: 'Auth redesign', fileCount: 2, contentChars: 42 })
        }
      >
        Stub attach codesketch
      </button>
    ) : null,
}));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

async function attachViaPicker() {
  await userEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
  await userEvent.click(screen.getByText('codesketch'));
  await userEvent.click(screen.getByRole('button', { name: 'Stub attach codesketch' }));
}

describe('MessageInput codesketch wiring', () => {
  beforeEach(() => {
    mocks.send.mockReset().mockResolvedValue('message-id');
    localStorage.clear();
  });

  it('attaches one chip without sending, removes it, then sends with draft ids', async () => {
    render(
      <AttachmentsProvider>
        <MessageInput chatroomId="room-1" />
      </AttachmentsProvider>
    );

    await attachViaPicker();
    expect(screen.getByText('Auth redesign · 2 files · 42 chars')).toBeInTheDocument();
    expect(mocks.send).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
    expect(screen.queryByText('Auth redesign · 2 files · 42 chars')).toBeNull();

    await attachViaPicker();
    expect(screen.getByText('Auth redesign · 2 files · 42 chars')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Please build this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({ attachedCodeSketchDraftIds: ['draft-1'] })
    );
  });
});
