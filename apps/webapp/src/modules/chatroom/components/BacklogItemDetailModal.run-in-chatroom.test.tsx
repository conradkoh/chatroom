/**
 * BacklogItemDetailModal — Run in Chatroom action, ephemeral-only picker,
 * waiting, failure and landing.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import React, { useContext } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BacklogItem } from './backlog';
import { BacklogItemDetailModal } from './BacklogItemDetailModal';
import {
  resetPendingComposerFocusForTests,
  takePendingComposerFocus,
} from '../utils/pendingComposerFocus';

const mockPush = vi.fn();
const mockAdd = vi.fn();

let liveItems: BacklogItem[] | undefined;
let children: Record<string, unknown>[] | undefined;
let host: { connected: boolean; hostCount: number } | undefined;
let record: Record<string, unknown> | undefined;
let listThrows = false;
const queriedRefs: unknown[] = [];

const mockCreateEphemeral = vi.fn();
const mockRetryEphemeral = vi.fn();
const mockRunBacklogItem = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock('next/dynamic', () => ({
  default: () => {
    const MockEditor = (props: Record<string, unknown>) => (
      <textarea data-testid="backlog-rich-text-editor" {...props} />
    );
    MockEditor.displayName = 'MockRichTextEditor';
    return MockEditor;
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (ref: unknown) => {
    if (ref === 'chatrooms:createEphemeralChatroom') return mockCreateEphemeral;
    if (ref === 'chatrooms:retryEphemeralChatroom') return mockRetryEphemeral;
    if (ref === 'chatrooms:runBacklogItemInEphemeralChatroom') return mockRunBacklogItem;
    return vi.fn().mockResolvedValue(undefined);
  },
  useSessionQuery: (ref: unknown) => {
    queriedRefs.push(ref);
    if (ref === 'backlog:getBacklogItemsByIds') return liveItems;
    if (ref === 'chatrooms:listEphemeralChildren') {
      if (listThrows) throw new Error('list failed');
      return children;
    }
    if (ref === 'ephemeralStarts:hasConnectedHost') return host;
    if (ref === 'ephemeralStarts:get') return record;
    return undefined;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    backlog: {
      deleteBacklogItem: 'backlog:deleteBacklogItem',
      markBacklogItemForReview: 'backlog:markBacklogItemForReview',
      completeBacklogItem: 'backlog:completeBacklogItem',
      sendBacklogItemBackForRework: 'backlog:sendBacklogItemBackForRework',
      reopenBacklogItem: 'backlog:reopenBacklogItem',
      closeBacklogItem: 'backlog:closeBacklogItem',
      updateBacklogItem: 'backlog:updateBacklogItem',
      getBacklogItemsByIds: 'backlog:getBacklogItemsByIds',
    },
    chatrooms: {
      createEphemeralChatroom: 'chatrooms:createEphemeralChatroom',
      retryEphemeralChatroom: 'chatrooms:retryEphemeralChatroom',
      runBacklogItemInEphemeralChatroom: 'chatrooms:runBacklogItemInEphemeralChatroom',
      listEphemeralChildren: 'chatrooms:listEphemeralChildren',
    },
    ephemeralStarts: {
      get: 'ephemeralStarts:get',
      hasConnectedHost: 'ephemeralStarts:hasConnectedHost',
    },
  },
}));

vi.mock('../attachments', () => ({
  useAttachments: () => ({ add: mockAdd, isAttached: () => false }),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
    'data-testid': testId,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    'data-testid'?: string;
  }) => (
    <button type="button" onClick={onClick} disabled={disabled} data-testid={testId}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

const AlertDialogCloseContext = React.createContext<() => void>(() => {});

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    children: React.ReactNode;
  }) =>
    open ? (
      <AlertDialogCloseContext.Provider value={() => onOpenChange?.(false)}>
        <div data-testid="alert-dialog">{children}</div>
      </AlertDialogCloseContext.Provider>
    ) : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogAction: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => {
    const close = useContext(AlertDialogCloseContext);
    return (
      <button type="button" onClick={close}>
        {children}
      </button>
    );
  },
}));

function makeItem(status: BacklogItem['status']): BacklogItem {
  return {
    _id: 'bl-1' as Id<'chatroom_backlog'>,
    chatroomId: 'room-home' as Id<'chatroom_rooms'>,
    createdBy: 'user',
    content: 'Test backlog item',
    status,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function ephemeralChild(id: string, name: string, phase = 'ready') {
  return {
    chatroomId: id,
    type: 'ephemeral',
    name,
    phase,
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: Date.now(),
  };
}

function renderModal(
  item = makeItem('backlog'),
  options: { currentChatroomId?: Id<'chatroom_rooms'> } = {}
) {
  const onClose = vi.fn();
  const view = render(
    <BacklogItemDetailModal
      isOpen
      item={item}
      itemId={item._id}
      currentChatroomId={options.currentChatroomId}
      onClose={onClose}
    />
  );
  return { ...view, onClose, item };
}

async function openPicker() {
  fireEvent.click(screen.getByTestId('backlog-run-in-chatroom'));
  await waitFor(() =>
    expect(
      screen.getByText('Run this item in a new ephemeral chatroom or an existing one.')
    ).toBeInTheDocument()
  );
  expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();
}

/** Click the FixedModal backdrop, which asks the modal to close. */
function clickBackdrop() {
  const backdrop = document.querySelector('[class*="bg-black/50"]');
  expect(backdrop).not.toBeNull();
  fireEvent.click(backdrop!);
}

beforeEach(() => {
  resetPendingComposerFocusForTests();
  queriedRefs.length = 0;
  mockPush.mockClear();
  mockAdd.mockClear();
  mockCreateEphemeral.mockReset();
  mockRetryEphemeral.mockReset();
  mockRunBacklogItem.mockReset();
  mockRunBacklogItem.mockResolvedValue({ status: 'sent' });
  record = undefined;
  listThrows = false;
  host = { connected: true, hostCount: 1 };
  children = [];
  liveItems = [makeItem('backlog')];
});

describe('Run in Chatroom action', () => {
  it('renders the action after Attach to Context for a backlog item', () => {
    renderModal();

    const run = screen.getByTestId('backlog-run-in-chatroom');
    expect(run).toHaveTextContent('Run in Chatroom');
    expect(run.previousElementSibling).toHaveTextContent('Attach to Context');
  });

  it.each(['pending_user_review', 'closed', 'deleted'] as const)(
    'renders no action for a %s item',
    (status) => {
      const item = makeItem(status as BacklogItem['status']);
      liveItems = [item];
      renderModal(item);

      expect(screen.queryByTestId('backlog-run-in-chatroom')).not.toBeInTheDocument();
    }
  );

  it('replaces the item body with the ephemeral-only picker and hides the item footer', async () => {
    renderModal();

    fireEvent.click(screen.getByTestId('backlog-run-in-chatroom'));

    await waitFor(() =>
      expect(
        screen.getByText('Run this item in a new ephemeral chatroom or an existing one.')
      ).toBeInTheDocument()
    );
    expect(screen.getAllByRole('heading', { name: 'Run in Chatroom' }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('backlog-detail-view-body')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Actions' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-current-tag')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByText('Current')).not.toBeInTheDocument();
    expect(queriedRefs).not.toContain('chatrooms:listByUser');
    expect(takePendingComposerFocus()).toBe(false);
    await waitFor(() => expect(screen.getByTestId('run-create-ephemeral')).toHaveFocus());
  });

  it('keeps focus in the picker while the host is unresolved, then focuses the primary', async () => {
    host = undefined;
    const { rerender, onClose, item } = renderModal();

    fireEvent.click(screen.getByTestId('backlog-run-in-chatroom'));
    const body = document.querySelector('[data-slot="run-picker-body"]');

    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();

    host = { connected: true, hostCount: 1 };
    rerender(<BacklogItemDetailModal isOpen item={item} itemId={item._id} onClose={onClose} />);

    await waitFor(() => expect(screen.getByTestId('run-create-ephemeral')).toHaveFocus());
  });

  it('returns to the item body on Cancel', async () => {
    renderModal();

    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByTestId('backlog-detail-view-body')).toBeInTheDocument();
    expect(
      screen.queryByText('Run this item in a new ephemeral chatroom or an existing one.')
    ).not.toBeInTheDocument();
  });

  it('returns to the item body on header Close, Escape and backdrop click', async () => {
    renderModal();

    await openPicker();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.getByTestId('backlog-detail-view-body')).toBeInTheDocument();

    await openPicker();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('backlog-detail-view-body')).toBeInTheDocument();

    await openPicker();
    clickBackdrop();
    await waitFor(() => expect(screen.getByTestId('backlog-detail-view-body')).toBeInTheDocument());
  });

  it('reports a closed item before confirm and never navigates', async () => {
    const { rerender, onClose } = renderModal();
    await openPicker();

    const closed = { ...makeItem('closed') };
    liveItems = [closed];
    rerender(<BacklogItemDetailModal isOpen item={closed} itemId={closed._id} onClose={onClose} />);

    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(screen.getByTestId('run-error')).toHaveTextContent(
      'This item is no longer available to run.'
    );
    expect(mockCreateEphemeral).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('reports a deleted item and offers only Close', () => {
    const item = makeItem('backlog');
    liveItems = [];
    renderModal(item);

    expect(screen.getByTestId('backlog-item-missing')).toHaveTextContent(
      'This item is no longer available to run.'
    );
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('run-confirm')).not.toBeInTheDocument();
  });

  it('shows the child-list error with retry and keeps the primary action usable', async () => {
    listThrows = true;
    children = [ephemeralChild('room-child', 'Alpha child')];
    const { onClose } = renderModal();

    fireEvent.click(screen.getByTestId('backlog-run-in-chatroom'));
    expect(await screen.findByTestId('run-picker-error')).toHaveTextContent(
      'Could not load existing ephemeral chatrooms'
    );
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    listThrows = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('radio', { name: /Alpha child/ })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Run in Chatroom existing ephemeral child', () => {
  async function selectChild() {
    await openPicker();
    const radio = await screen.findByRole('radio', { name: /Alpha child/ });
    fireEvent.click(radio);
    expect(screen.getByTestId('run-confirm')).toBeEnabled();
    fireEvent.click(screen.getByTestId('run-confirm'));
  }

  it('runs an existing child and navigates with no draft', async () => {
    children = [ephemeralChild('room-child', 'Alpha child')];
    const { onClose } = renderModal();

    await selectChild();

    await waitFor(() =>
      expect(mockRunBacklogItem).toHaveBeenCalledWith({
        chatroomId: 'room-child',
        backlogItemId: 'bl-1',
      })
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=room-child'));
    expect(takePendingComposerFocus()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reports a closed item before running and calls no mutation', async () => {
    children = [ephemeralChild('room-child', 'Alpha child')];
    const { rerender, onClose, item } = renderModal();

    await openPicker();
    const radio = await screen.findByRole('radio', { name: /Alpha child/ });
    fireEvent.click(radio);
    const closed = { ...makeItem('closed') };
    liveItems = [closed];
    rerender(<BacklogItemDetailModal isOpen item={closed} itemId={closed._id} onClose={onClose} />);

    fireEvent.click(screen.getByTestId('run-confirm'));

    expect(screen.getByTestId('run-error')).toHaveTextContent(
      'This item is no longer available to run.'
    );
    expect(mockRunBacklogItem).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(item._id).toBe(closed._id);
  });

  it('reports a rejected child run and stays on the picker', async () => {
    children = [ephemeralChild('room-child', 'Alpha child')];
    mockRunBacklogItem.mockRejectedValue(new Error('conflict'));
    const { onClose } = renderModal();

    await selectChild();

    expect(await screen.findByTestId('run-error')).toHaveTextContent(
      'Could not run this item. Try again.'
    );
    expect(screen.getByTestId('run-confirm')).toBeEnabled();
    expect(screen.getByRole('radio', { name: /Alpha child/ })).toBeChecked();
    expect(mockPush).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('calls the run mutation once and blocks close, escape and radios while in flight', async () => {
    children = [ephemeralChild('room-child', 'Alpha child')];
    let resolveRun: (value: { status: string }) => void = () => {};
    mockRunBacklogItem.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        })
    );
    const { onClose } = renderModal();

    await openPicker();
    const radio = await screen.findByRole('radio', { name: /Alpha child/ });
    fireEvent.click(radio);
    fireEvent.click(screen.getByTestId('run-confirm'));
    fireEvent.click(screen.getByTestId('run-confirm'));

    expect(mockRunBacklogItem).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-confirm')).toHaveTextContent('Running…');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Alpha child/ })).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.keyDown(window, { key: 'Escape' });
    clickBackdrop();
    expect(screen.getByTestId('run-confirm')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => resolveRun({ status: 'sent' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=room-child'));
  });

  it('does not set the focus seam when the child room is already open', async () => {
    children = [ephemeralChild('room-child', 'Alpha child')];
    const { onClose } = renderModal(makeItem('backlog'), {
      currentChatroomId: 'room-child' as Id<'chatroom_rooms'>,
    });

    await selectChild();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=room-child'));
    expect(takePendingComposerFocus()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Run in Chatroom ephemeral setup', () => {
  it('creates one request for the item home and opens the waiting phase', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeInTheDocument()
    );
    expect(
      screen.getByText(
        'You can close this dialog. When setup finishes, the agents start and receive this item automatically.'
      )
    ).toBeInTheDocument();
    expect(mockCreateEphemeral).toHaveBeenCalledTimes(1);
    expect(mockCreateEphemeral).toHaveBeenCalledWith({
      parentChatroomId: 'room-home',
      idempotencyKey: expect.any(String),
      runBacklogItemId: 'bl-1',
    });
    expect(screen.getAllByTestId(/^run-step-/)).toHaveLength(6);
  });

  it('calls the create mutation once when the primary action is double-clicked', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(mockCreateEphemeral).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeInTheDocument()
    );
  });

  it('keeps the picker open and reports a failed create', async () => {
    mockCreateEphemeral.mockRejectedValue(new Error('no host'));
    const { onClose } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(await screen.findByTestId('run-error')).toHaveTextContent(
      'Could not start setup. Try again.'
    );
    expect(screen.getByTestId('run-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('blocks close, cancel and navigation while create is in flight', async () => {
    let resolveCreate: (value: { chatroomId: string; startRequestId: string }) => void = () => {};
    mockCreateEphemeral.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    const { onClose } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByTestId('run-create-ephemeral')).toHaveTextContent('Starting setup…');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.keyDown(window, { key: 'Escape' });
    clickBackdrop();
    expect(screen.getByTestId('run-create-ephemeral')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();

    await act(async () => resolveCreate({ chatroomId: 'room-child', startRequestId: 'request-1' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeInTheDocument()
    );
  });

  it('asks for confirmation before closing a running setup', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    const { onClose } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    await screen.findByRole('heading', { name: 'Setting up a new chatroom' });

    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.getByText('Close while setup continues?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Setup continues on the host. When it finishes, the agents start and receive this item automatically.'
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(screen.queryByText('Close while setup continues?')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes from the confirmation without navigating', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    const { onClose } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    await screen.findByRole('heading', { name: 'Setting up a new chatroom' });

    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows the slice 4 failure and retries the same child', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    mockRetryEphemeral.mockResolvedValue({ startRequestId: 'request-2' });
    const { rerender, onClose, item } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    await screen.findByRole('heading', { name: 'Setting up a new chatroom' });

    record = {
      status: 'failed',
      errorCategory: 'docker-unavailable',
      failedStep: 'prepare-image',
      errorMessage: 'The host cannot reach Docker. Check Docker on the host, then try again.',
      steps: [],
    };
    rerender(<BacklogItemDetailModal isOpen item={item} itemId={item._id} onClose={onClose} />);

    const failure = await screen.findByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'docker-unavailable');
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Prepare the image');
    expect(screen.getByTestId('run-retry')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('run-retry'));

    await waitFor(() =>
      expect(mockRetryEphemeral).toHaveBeenCalledWith({ chatroomId: 'room-child' })
    );
    expect(mockCreateEphemeral).toHaveBeenCalledTimes(1);
  });

  it('lands once when the request is ready', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    const { rerender, onClose, item } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    await screen.findByRole('heading', { name: 'Setting up a new chatroom' });

    record = { status: 'ready', steps: [] };
    rerender(<BacklogItemDetailModal isOpen item={item} itemId={item._id} onClose={onClose} />);

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=room-child'));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<BacklogItemDetailModal isOpen item={item} itemId={item._id} onClose={onClose} />);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not land when the item stops being runnable during setup', async () => {
    mockCreateEphemeral.mockResolvedValue({
      chatroomId: 'room-child',
      startRequestId: 'request-1',
    });
    const { rerender, onClose, item } = renderModal();

    await openPicker();
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    await screen.findByRole('heading', { name: 'Setting up a new chatroom' });

    const closed = makeItem('closed');
    liveItems = [closed];
    record = { status: 'ready', steps: [] };
    rerender(<BacklogItemDetailModal isOpen item={closed} itemId={closed._id} onClose={onClose} />);

    expect(await screen.findByTestId('run-error')).toHaveTextContent(
      'This item is no longer available to run.'
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(item._id).toBe(closed._id);
  });
});
