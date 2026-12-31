/**
 * MessageInput — a draft send goes straight to messages.sendMessage with no favourites plan.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachmentsProvider } from '../attachments';
import { MessageInput, type MessageInputProps } from './MessageInput';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  send: vi.fn().mockResolvedValue('message-id'),
}));

vi.mock('convex/react', () => ({ useConvex: () => ({ query: mocks.query }) }));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.send,
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: { sendMessage: 'messages:sendMessage' },
    workspaceFiles: {
      generateWorkspaceFileUploadUrl: 'workspaceFiles:generateWorkspaceFileUploadUrl',
      requestFileWrite: 'workspaceFiles:requestFileWrite',
      discardUnattachedWorkspaceUpload: 'workspaceFiles:discardUnattachedWorkspaceUpload',
    },
  },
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

function renderComposer(onMessageSent?: MessageInputProps['onMessageSent']) {
  return render(
    <AttachmentsProvider>
      <MessageInput chatroomId="room-1" onMessageSent={onMessageSent} />
    </AttachmentsProvider>
  );
}

describe('MessageInput direct send', () => {
  beforeEach(() => {
    mocks.query.mockReset();
    mocks.send.mockReset().mockResolvedValue('message-id');
    localStorage.clear();
  });

  it('sends directly without the favourites plan, dialog or warning', async () => {
    renderComposer();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  hello team  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ content: 'hello team' }));
    expect(mocks.query).not.toHaveBeenCalled();
    expect(screen.queryByTestId('start-favourites-dialog')).toBeNull();
    expect(screen.queryByTestId('composer-favourites-not-checked')).toBeNull();
  });

  it('notifies onMessageSent exactly once on a successful send', async () => {
    const onMessageSent = vi.fn();
    renderComposer(onMessageSent);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    // The cleared textbox proves the post-send cleanup finished before we count calls.
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(onMessageSent).toHaveBeenCalledTimes(1);
  });

  it('does not notify onMessageSent when the send fails', async () => {
    const onMessageSent = vi.fn();
    mocks.send.mockRejectedValueOnce(new Error('network down'));
    renderComposer(onMessageSent);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(onMessageSent).not.toHaveBeenCalled();
  });

  it('keeps the Send button idle-labelled while a send is pending', async () => {
    mocks.send.mockReturnValue(new Promise(() => {}));
    renderComposer();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    const button = screen.getByRole('button', { name: 'Send message' });
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).toHaveAttribute('title', 'Right-click or long-press to schedule');
  });
});
