/**
 * QueuedMessagesModal — the full queued list.
 *
 * Only the Convex session adapter is mocked (the same boundary the
 * ReorderableQueuedList test uses). The modal, the shared list, the hook and the
 * rows are the real implementations.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QueuedMessagesModal } from './QueuedMessagesModal';
import type { Message } from '../../types/message';

const { sessionMutation } = vi.hoisted(() => ({ sessionMutation: vi.fn() }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => [],
  useSessionMutation: () => sessionMutation,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: {
      enqueueMessageAtFront: 'messages:enqueueMessageAtFront',
      reorderQueuedMessage: 'messages:reorderQueuedMessage',
      updateQueuedMessageEnvelope: 'messages:updateQueuedMessageEnvelope',
      updateUserMessageOrTask: 'messages:updateUserMessageOrTask',
      deleteUserMessageOrTask: 'messages:deleteUserMessageOrTask',
    },
    tasks: {},
  },
}));

vi.mock('next/dynamic', () => ({
  default: () =>
    function MockRichTextEditor({
      value,
      onChange,
    }: {
      value: string;
      onChange: (value: string) => void;
    }) {
      return (
        <textarea aria-label="Message" value={value} onChange={(e) => onChange(e.target.value)} />
      );
    },
}));

const CHATROOM_ID = 'chatroom-1' as Id<'chatroom_rooms'>;
const noop = vi.fn().mockResolvedValue(undefined);

function makeMessage(id: string): Message {
  return {
    _id: id,
    type: 'message',
    senderRole: 'user',
    content: `Queued ${id}`,
    _creationTime: Date.now(),
    isQueued: true,
  };
}

const A = makeMessage('a');
const B = makeMessage('b');
const C = makeMessage('c');

/** The add-to-front dialog root; the list dialog also has a Cancel/Close, so scope queries. */
function addDialogElement(): HTMLElement {
  const heading = screen.getByText('Add to Front of Queue');
  const dialog = heading.closest('[role="dialog"]');
  if (!(dialog instanceof HTMLElement)) throw new Error('add dialog not found');
  return dialog;
}

const typeIntoAddDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'priority message');
};

beforeEach(() => {
  sessionMutation.mockReset();
  sessionMutation.mockResolvedValue('ok');
  noop.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('QueuedMessagesModal', () => {
  it('makes every row in the full list reorderable and stops the last row at the end', async () => {
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B, C]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    expect(screen.getByTestId('queued-reorder-handle-a')).toBeInTheDocument();
    expect(screen.getByTestId('queued-reorder-handle-b')).toBeInTheDocument();
    expect(screen.getByTestId('queued-reorder-handle-c')).toBeInTheDocument();

    await user.click(screen.getByTestId('queued-reorder-handle-c'));
    await user.keyboard('{ArrowDown}');

    const moveDown = screen.getByTestId('queued-move-down');
    expect(moveDown).toBeDisabled();
    expect(moveDown).toHaveAttribute('title', 'Already last');
    expect(sessionMutation).not.toHaveBeenCalled();
  });

  it('shows the empty state for no messages', () => {
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    expect(screen.getByText('No queued messages')).toBeInTheDocument();
  });

  it('pins reorder feedback to the top while the list scrolls', async () => {
    sessionMutation.mockRejectedValue(new Error('network'));
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    await user.click(screen.getByTestId('queued-reorder-handle-a'));
    await user.keyboard('{ArrowDown}');
    await user.keyboard(' ');

    const feedback = await screen.findByTestId('queued-reorder-feedback');
    expect(feedback.className).toContain('sticky');
    await waitFor(() =>
      expect(screen.getByTestId('queued-reorder-feedback')).toHaveTextContent(
        "Couldn't reorder queued messages. The order was restored."
      )
    );
  });

  it('renders no handles while disabled', () => {
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B, C]}
        enabled={false}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    expect(screen.getByText('Queued a')).toBeInTheDocument();
    expect(
      document.querySelector('[data-testid^="queued-reorder-handle-"]')
    ).not.toBeInTheDocument();
  });

  it('renders the add-to-front action in the header and opens the add dialog', async () => {
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B, C]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    const addButton = screen.getByTestId('queued-modal-front-add-button');
    expect(addButton).toHaveAttribute('aria-label', 'Add message to front of queue');
    expect(screen.queryByText('Add to Front of Queue')).not.toBeInTheDocument();

    await user.click(addButton);

    expect(screen.getByText('Add to Front of Queue')).toBeInTheDocument();
  });

  it('keeps the add-to-front action available in the empty state', async () => {
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    expect(screen.getByText('Queued Messages (0)')).toBeInTheDocument();
    expect(screen.getByText('No queued messages')).toBeInTheDocument();

    await user.click(screen.getByTestId('queued-modal-front-add-button'));

    expect(screen.getByText('Add to Front of Queue')).toBeInTheDocument();
  });

  it('enqueues at the front once and closes only the add dialog', async () => {
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    await user.click(screen.getByTestId('queued-modal-front-add-button'));
    await typeIntoAddDialog(user);
    await user.click(screen.getByRole('button', { name: 'Add to Queue' }));

    await waitFor(() => expect(sessionMutation).toHaveBeenCalledTimes(1));
    expect(sessionMutation).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      content: 'priority message',
    });
    await waitFor(() =>
      expect(screen.queryByText('Add to Front of Queue')).not.toBeInTheDocument()
    );
    expect(screen.getByText('Queued Messages (2)')).toBeInTheDocument();
    expect(noop).not.toHaveBeenCalled();
  });

  it('keeps the add dialog open with its error when enqueueing fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionMutation.mockRejectedValue(new Error('network'));
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    await user.click(screen.getByTestId('queued-modal-front-add-button'));
    await typeIntoAddDialog(user);
    await user.click(screen.getByRole('button', { name: 'Add to Queue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to add message to front of queue'
    );
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('priority message');
    expect(screen.getByText('Queued Messages (2)')).toBeInTheDocument();
  });

  it('does not disturb a lifted row when the add dialog is opened and cancelled', async () => {
    const user = userEvent.setup();
    render(
      <QueuedMessagesModal
        chatroomId={CHATROOM_ID}
        messages={[A, B, C]}
        onClose={vi.fn()}
        onDelete={noop}
      />
    );

    await user.click(screen.getByTestId('queued-reorder-handle-a'));
    expect(screen.getByTestId('queued-reorder-handle-a')).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByTestId('queued-modal-front-add-button'));
    // The lifted row also has a Cancel button; scope to the add dialog.
    await user.click(within(addDialogElement()).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Add to Front of Queue')).not.toBeInTheDocument();
    expect(screen.getByTestId('queued-reorder-handle-a')).toHaveAttribute('aria-pressed', 'true');
    expect(sessionMutation).not.toHaveBeenCalled();
  });
});
