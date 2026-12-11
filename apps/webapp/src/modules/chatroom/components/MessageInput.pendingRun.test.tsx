/**
 * MessageInput — the one-shot draft attachment from a Run in Chatroom landing.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useLayoutEffect } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Attachment, BacklogAttachment } from '../attachments';
import { AttachmentsProvider, useAttachments } from '../attachments';
import { MessageInput } from './MessageInput';
import {
  peekPendingComposerRun,
  requestComposerRunAfterNavigation,
  resetPendingComposerRunForTests,
} from './run-in-chatroom/pendingComposerRun';
import {
  resetPendingComposerFocusForTests,
  requestComposerFocusAfterNavigation,
} from '../utils/pendingComposerFocus';

const mockSendMessage = vi.fn().mockResolvedValue('msg-id');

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

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: async () => ({ activeTeam: null, workspaceCount: 0, offers: [] }) }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockSendMessage,
  useSessionId: () => ['test-session'],
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: { sendMessage: 'messages:sendMessage' },
    backlog: { updateBacklogItem: 'backlog:updateBacklogItem' },
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
  },
}));

vi.mock('../hooks/useTriggerAutocomplete', () => ({
  useTriggerAutocomplete: () => ({
    state: { visible: false, results: [], selectedIndex: 0, position: null },
    handleInputChange: vi.fn(),
    handleKeyDown: vi.fn(() => false),
    handleSelect: vi.fn(),
    setSelectedIndex: vi.fn(),
  }),
}));

vi.mock('./FileReferenceAutocomplete', () => ({
  FileReferenceAutocomplete: () => null,
}));

vi.mock('../hooks/useChatInputFileDrop', () => ({
  useChatInputFileDrop: () => ({
    uploadJobs: [],
    isDragging: false,
    handleDragEnter: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDragOver: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));

function Probe() {
  const { attachments } = useAttachments();
  return (
    <ul data-testid="attachment-probe">
      {attachments.map((attachment) => (
        <li key={`${attachment.type}-${attachment.id}`}>
          {attachment.type}:{attachment.id}
        </li>
      ))}
    </ul>
  );
}

/** Adds attachments before MessageInput's mount effect runs. */
function Seed({ items }: { items: Attachment[] }) {
  const { add } = useAttachments();
  useLayoutEffect(() => {
    for (const item of items) add(item);
  }, [add, items]);
  return null;
}

function backlogAttachment(id = 'bl-1'): BacklogAttachment {
  return { type: 'backlog', id: id as Id<'chatroom_backlog'>, content: `Item ${id}` };
}

function renderComposer({ chatroomId = 'room-b' } = {}) {
  return render(
    <AttachmentsProvider>
      <Probe />
      <MessageInput chatroomId={chatroomId} />
    </AttachmentsProvider>
  );
}

beforeEach(() => {
  resetPendingComposerRunForTests();
  resetPendingComposerFocusForTests();
  mockSendMessage.mockClear();
  localStorage.clear();
});

describe('MessageInput pending run', () => {
  it('adds one pending backlog attachment on mount', async () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });

    renderComposer();

    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );
    expect(screen.getByLabelText('View attached backlog item')).toBeInTheDocument();
  });

  it('keeps the existing draft text and focuses the textarea', async () => {
    localStorage.setItem(
      'chatroom-draft:room-b',
      JSON.stringify({ content: 'Draft text', updatedAt: Date.now() })
    );
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });
    requestComposerFocusAfterNavigation();

    renderComposer();

    const textarea = screen.getByRole('textbox');
    expect(textarea).toHaveValue('Draft text');
    expect(textarea).toHaveFocus();
    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );
  });

  it('adds no second attachment when the item is already attached', async () => {
    const { rerender } = render(
      <AttachmentsProvider>
        <Seed items={[backlogAttachment()]} />
        <Probe />
      </AttachmentsProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );

    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });
    rerender(
      <AttachmentsProvider>
        <Probe />
        <MessageInput chatroomId="room-b" />
      </AttachmentsProvider>
    );

    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );
    expect(screen.getByTestId('attachment-probe').querySelectorAll('li')).toHaveLength(1);
    expect(screen.queryByTestId('composer-run-attachment-notice')).not.toBeInTheDocument();
  });

  it('keeps a full composer and shows a dismissible inline notice', async () => {
    const full = Array.from({ length: 10 }, (_, index) => backlogAttachment(`full-${index}`));
    const { rerender } = render(
      <AttachmentsProvider>
        <Seed items={full} />
        <Probe />
      </AttachmentsProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe').querySelectorAll('li')).toHaveLength(10)
    );

    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });
    requestComposerFocusAfterNavigation();
    rerender(
      <AttachmentsProvider>
        <Probe />
        <MessageInput chatroomId="room-b" />
      </AttachmentsProvider>
    );

    await waitFor(() =>
      expect(screen.getByTestId('composer-run-attachment-notice')).toHaveTextContent(
        'This item was not attached: the composer already holds 10 attachments.'
      )
    );
    expect(screen.getByTestId('attachment-probe').querySelectorAll('li')).toHaveLength(10);
    expect(screen.getByRole('textbox')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('composer-run-attachment-notice')).not.toBeInTheDocument();
  });

  it('never sends a message on landing', async () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });

    renderComposer();

    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  it('leaves a run for another chatroom for the destination composer', async () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-other' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });

    renderComposer();

    await waitFor(() => expect(screen.getByTestId('attachment-probe')).toBeInTheDocument());
    expect(screen.getByTestId('attachment-probe').querySelectorAll('li')).toHaveLength(0);
    expect(peekPendingComposerRun()?.chatroomId).toBe('room-other');
  });

  it('takes the pending payload once across remounts', async () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: backlogAttachment(),
      view: 'messages',
    });
    const { rerender } = renderComposer();

    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );

    rerender(
      <AttachmentsProvider>
        <Probe />
        <MessageInput chatroomId="room-b" />
      </AttachmentsProvider>
    );

    await waitFor(() =>
      expect(screen.getByTestId('attachment-probe')).toHaveTextContent('backlog:bl-1')
    );
    expect(screen.getByTestId('attachment-probe').querySelectorAll('li')).toHaveLength(1);
  });
});
