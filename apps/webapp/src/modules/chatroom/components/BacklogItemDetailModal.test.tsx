/**
 * BacklogItemDetailModal — editor initialization and delete action.
 *
 * Backlog-status items open directly in the WYSIWYG editor; other statuses
 * open in read-only markdown view. Delete action shows confirmation dialog.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BacklogItem } from './backlog';
import { BacklogItemDetailModal } from './BacklogItemDetailModal';
import { resetOverlayDismissStackForTests } from './shared/overlayDismissStack';

// jsdom does not provide matchMedia (used by the team picker's responsive shell).
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const mocks = vi.hoisted(() => ({ createRoom: vi.fn() }));

vi.mock('../features/breakout-rooms/hooks/useBreakoutRoomActions', () => ({
  useBreakoutRoomActions: () => ({
    createRoom: mocks.createRoom,
    retireRoom: vi.fn(),
    restartRoom: vi.fn(),
    markSeen: vi.fn(),
  }),
}));

vi.mock('../features/breakout-rooms/hooks/useBreakoutRooms', () => ({
  useBreakoutAvailability: () => ({
    parentChatroomId: 'room-1',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    dockerState: 'ready',
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentials: {
      anthropic: { configured: true },
      opencode: { configured: false },
    },
    credentialCommands: {
      anthropic: 'chatroom machine breakout-credential set',
      opencode: 'chatroom machine breakout-credential set --provider opencode',
    },
  }),
}));

interface ChatroomTeamMock {
  structure:
    { teamId: string; teamName: string; roles: { role: string }[]; entryPoint: string } | undefined;
  teamId: string | undefined;
  teamName: string | undefined;
  teamRoles: string[];
  entryPoint: string | undefined;
  isLoading: boolean;
}

// The parent team is mutable so a test can resolve it after the deploy dialog has mounted.
const teamState = vi.hoisted(() => ({
  current: null as ChatroomTeamMock | null,
}));

vi.mock('../hooks/useChatroomTeam', () => ({
  useChatroomTeam: () => teamState.current,
}));

function duoTeam(): ChatroomTeamMock {
  return {
    structure: { teamId: 'duo', teamName: 'Duo', roles: [], entryPoint: 'planner' },
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: ['planner', 'builder'],
    entryPoint: 'planner',
    isLoading: false,
  };
}

beforeEach(() => {
  teamState.current = duoTeam();
});

const mockDeleteBacklogItem = vi.fn().mockResolvedValue({ success: true });

vi.mock('next/dynamic', () => ({
  default: () => {
    const MockEditor = (props: Record<string, unknown>) => {
      const { value, onChange, initialClickCoords, ...rest } = props as {
        value: string;
        onChange: (md: string) => void;
        initialClickCoords?: { left: number; top: number } | null;
      };
      return (
        <textarea
          data-testid="backlog-rich-text-editor"
          data-initial-click-coords={
            initialClickCoords ? `${initialClickCoords.left},${initialClickCoords.top}` : ''
          }
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...rest}
        />
      );
    };
    MockEditor.displayName = 'MockRichTextEditor';
    return MockEditor;
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (ref: unknown) => {
    if (ref === 'backlog:deleteBacklogItem') return mockDeleteBacklogItem;
    return vi.fn().mockResolvedValue(undefined);
  },
  useSessionQuery: () => undefined,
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
    },
  },
}));

vi.mock('../attachments', () => ({
  useAttachments: () => ({ add: vi.fn(), isAttached: () => false }),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => (
    <div>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
  }) => <button onClick={onClick}>{children}</button>,
  DropdownMenuSeparator: () => <hr />,
}));

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="delete-confirm-dialog">{children}</div> : null,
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
  }) => <button onClick={onClick}>{children}</button>,
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));

function makeBacklogItem(status: BacklogItem['status']): BacklogItem {
  return {
    _id: 'bl-1' as Id<'chatroom_backlog'>,
    chatroomId: 'room-1' as Id<'chatroom_rooms'>,
    createdBy: 'user',
    content: 'Test backlog item',
    status,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('BacklogItemDetailModal editor initialization', () => {
  it('opens in view mode for backlog status (no Save on open)', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    expect(screen.queryByTestId('backlog-rich-text-editor')).not.toBeInTheDocument();
    expect(screen.queryByText('Save')).not.toBeInTheDocument();
  });

  it('clicking content enters edit mode for backlog status', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('Test backlog item'));

    expect(screen.getByTestId('backlog-rich-text-editor')).toBeInTheDocument();
    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByText('Cancel')).toBeInTheDocument();
  });

  it('clicking empty area below short content enters edit mode', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    // Click the container itself (below markdown text — simulates empty area)
    fireEvent.click(viewBody);

    expect(screen.getByTestId('backlog-rich-text-editor')).toBeInTheDocument();
  });

  it('passes click coordinates when entering edit mode via click', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    fireEvent.click(viewBody, { clientX: 120, clientY: 340 });

    const editor = screen.getByTestId('backlog-rich-text-editor');
    expect(editor.getAttribute('data-initial-click-coords')).toBe('120,340');
  });

  it('passes no click coordinates when entering edit mode via keyboard', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    fireEvent.keyDown(viewBody, { key: 'Enter' });

    const editor = screen.getByTestId('backlog-rich-text-editor');
    expect(editor.getAttribute('data-initial-click-coords')).toBe('');
  });

  it('clears click coordinates when edit is cancelled', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    fireEvent.click(viewBody, { clientX: 120, clientY: 340 });
    expect(screen.getByTestId('backlog-rich-text-editor')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Cancel'));
    // Re-enter via keyboard — stale click coordinates must not leak through.
    fireEvent.keyDown(screen.getByTestId('backlog-detail-view-body'), { key: 'Enter' });

    expect(
      screen.getByTestId('backlog-rich-text-editor').getAttribute('data-initial-click-coords')
    ).toBe('');
  });

  it('cancel resets the draft to the original content', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('Test backlog item'));
    const editor = screen.getByTestId('backlog-rich-text-editor') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'changed draft' } });
    expect(editor.value).toBe('changed draft');

    fireEvent.click(screen.getByText('Cancel'));

    fireEvent.click(screen.getByText('Test backlog item'));
    expect((screen.getByTestId('backlog-rich-text-editor') as HTMLTextAreaElement).value).toBe(
      'Test backlog item'
    );
  });

  it('shows Edit in Actions menu for backlog status', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('Actions'));
    fireEvent.click(screen.getByText('Edit'));
    expect(screen.getByTestId('backlog-rich-text-editor')).toBeInTheDocument();
  });

  it('does not show Edit in Actions menu for pending_user_review status', () => {
    render(
      <BacklogItemDetailModal
        isOpen
        item={makeBacklogItem('pending_user_review')}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Actions'));
    expect(screen.queryByText('Edit')).not.toBeInTheDocument();
  });

  it('opens in view mode for pending_user_review status', () => {
    render(
      <BacklogItemDetailModal
        isOpen
        item={makeBacklogItem('pending_user_review')}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByTestId('backlog-rich-text-editor')).not.toBeInTheDocument();
    expect(screen.queryByText('Save')).not.toBeInTheDocument();
    expect(screen.getByText('Mark Complete')).toBeInTheDocument();
  });

  it('opens in view mode for closed status', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('closed')} onClose={vi.fn()} />);

    expect(screen.queryByTestId('backlog-rich-text-editor')).not.toBeInTheDocument();
    expect(screen.queryByText('Save')).not.toBeInTheDocument();
    expect(screen.getByText('Reopen')).toBeInTheDocument();
  });
});

describe('BacklogItemDetailModal preview spacing', () => {
  const markdownWithSpacers =
    'This is some content!\n\n&nbsp;\n\n```txt\nasdasd\nasdsad\n```\n\n&nbsp;\n';

  function makeItemWithContent(content: string): BacklogItem {
    return { ...makeBacklogItem('backlog'), content };
  }

  it('renders nbsp spacer paragraphs around code blocks in view mode', () => {
    render(
      <BacklogItemDetailModal
        isOpen
        item={makeItemWithContent(markdownWithSpacers)}
        onClose={vi.fn()}
      />
    );

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    const spacers = viewBody.querySelectorAll('p.min-h-\\[1\\.5em\\][aria-hidden="true"]');
    expect(spacers).toHaveLength(2);
    expect(within(viewBody).getByText('This is some content!')).toBeInTheDocument();
    expect(viewBody.querySelector('code')).toHaveTextContent('asdasd');
  });

  it('does not render spacer paragraphs for legacy whitespace-only blank lines', () => {
    const legacyMarkdown = 'This is some content!\n\n   \n\n```txt\nasdasd\nasdsad\n```\n\n   \n';
    render(
      <BacklogItemDetailModal isOpen item={makeItemWithContent(legacyMarkdown)} onClose={vi.fn()} />
    );

    const viewBody = screen.getByTestId('backlog-detail-view-body');
    expect(viewBody.querySelectorAll('p.min-h-\\[1\\.5em\\][aria-hidden="true"]')).toHaveLength(0);
  });
});

describe('BacklogItemDetailModal delete action', () => {
  beforeEach(() => {
    mockDeleteBacklogItem.mockReset();
    mockDeleteBacklogItem.mockResolvedValue({ success: true });
  });

  it('confirms then calls deleteBacklogItem for a closed item', async () => {
    const onClose = vi.fn();
    const item = makeBacklogItem('closed');
    render(<BacklogItemDetailModal isOpen item={item} onClose={onClose} />);

    fireEvent.click(screen.getByText('Actions'));
    fireEvent.click(screen.getByText('Delete'));

    const dialog = screen.getByTestId('delete-confirm-dialog');
    expect(within(dialog).getByText('Delete backlog item?')).toBeInTheDocument();
    expect(within(dialog).getByText('This cannot be undone.')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByText('Delete'));

    await waitFor(() => {
      expect(mockDeleteBacklogItem).toHaveBeenCalledWith({
        chatroomId: item.chatroomId,
        itemId: item._id,
      });
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('shows Delete for pending_user_review items', () => {
    const item = makeBacklogItem('pending_user_review');
    const { unmount } = render(<BacklogItemDetailModal isOpen item={item} onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('Actions'));
    expect(screen.getAllByText('Delete').length).toBeGreaterThan(0);
    unmount();
  });

  it('shows Delete for closed items', () => {
    const item = makeBacklogItem('closed');
    render(<BacklogItemDetailModal isOpen item={item} onClose={vi.fn()} />);

    fireEvent.click(screen.getByText('Actions'));
    expect(screen.getAllByText('Delete').length).toBeGreaterThan(0);
  });
});

describe('BacklogItemDetailModal deploy to breakout', () => {
  beforeEach(() => {
    resetOverlayDismissStackForTests();
    mocks.createRoom.mockReset();
    mocks.createRoom.mockResolvedValue({ chatroomId: 'room-9' });
    teamState.current = duoTeam();
  });

  afterEach(() => {
    resetOverlayDismissStackForTests();
  });

  it('offers Deploy to breakout for an unclaimed backlog item', () => {
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    expect(screen.getByTestId('backlog-detail-deploy')).toHaveTextContent('Deploy to breakout');
    expect(screen.queryByTestId('backlog-detail-breakout-claim')).toBeNull();
  });

  it('shows the claim literal and no deploy action for a claimed item', () => {
    const item = {
      ...makeBacklogItem('backlog'),
      breakoutClaim: { chatroomId: 'room-9' as Id<'chatroom_rooms'>, roomName: 'Breakout 3' },
    };
    render(<BacklogItemDetailModal isOpen item={item} onClose={vi.fn()} />);

    expect(screen.getByTestId('backlog-detail-breakout-claim')).toHaveTextContent(
      'In breakout: Breakout 3'
    );
    expect(screen.queryByTestId('backlog-detail-deploy')).toBeNull();
    expect(screen.getByText('Actions')).toBeInTheDocument();
  });

  it.each(['pending_user_review', 'closed'] as const)(
    'does not offer Deploy for %s items',
    (status) => {
      render(<BacklogItemDetailModal isOpen item={makeBacklogItem(status)} onClose={vi.fn()} />);

      expect(screen.queryByTestId('backlog-detail-deploy')).toBeNull();
    }
  );

  it('opens the seeded dialog with the parent team and the item title', async () => {
    const user = userEvent.setup();
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={vi.fn()} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));

    const dialog = await screen.findByTestId('create-breakout-room-dialog');
    expect(within(dialog).getByText('Deploy to a breakout room')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Test backlog item');
    expect(within(dialog).getByTestId('create-breakout-room-seed')).toHaveTextContent(
      'Test backlog item'
    );
    expect(within(dialog).getByText('Duo')).toBeInTheDocument();
  });

  it('submits the parent team when it resolves after the deploy dialog opens', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    teamState.current = {
      structure: undefined,
      teamId: undefined,
      teamName: undefined,
      teamRoles: [],
      entryPoint: undefined,
      isLoading: true,
    };
    const { rerender } = render(
      <BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />
    );

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    // The dialog mounted before the parent team arrived: the global default (Trio) is shown.
    expect(await screen.findByText('Trio')).toBeInTheDocument();

    teamState.current = duoTeam();
    rerender(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />);

    expect(await screen.findByText('Duo')).toBeInTheDocument();
    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0].teamStructureId).toBe('duo');
  });

  it('closes the dialog and the detail after a successful deploy', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0]).toEqual({
      parentChatroomId: 'room-1',
      clientRequestId: expect.any(String),
      name: 'Test backlog item',
      teamStructureId: 'duo',
      backlogItemId: 'bl-1',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('create-breakout-room-dialog')).not.toBeInTheDocument();
  });

  it('keeps both open and shows the mapped refusal', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.createRoom.mockRejectedValue(
      new ConvexError({ code: 'INVALID_ITEM_STATUS', message: 'x' })
    );
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    await user.click(screen.getByTestId('create-breakout-room-submit'));

    expect(await screen.findByTestId('create-breakout-room-error')).toHaveTextContent(
      'Only an item in the backlog can be deployed.'
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('backlog-detail-view-body')).toBeInTheDocument();
  });

  it('Escape with the deploy dialog open closes only the dialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    await screen.findByTestId('create-breakout-room-dialog');

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByTestId('create-breakout-room-dialog')).not.toBeInTheDocument()
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('backlog-detail-deploy')).toBeInTheDocument();
  });

  it('does not reopen the deploy dialog after a claim release while the detail is open', async () => {
    const user = userEvent.setup();
    const item = makeBacklogItem('backlog');
    const claimed = {
      ...item,
      breakoutClaim: { chatroomId: 'room-9' as Id<'chatroom_rooms'>, roomName: 'Breakout 3' },
    };
    const { rerender } = render(<BacklogItemDetailModal isOpen item={item} onClose={vi.fn()} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    await screen.findByTestId('create-breakout-room-dialog');

    rerender(<BacklogItemDetailModal isOpen item={claimed} onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.queryByTestId('create-breakout-room-dialog')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('backlog-detail-breakout-claim')).toBeInTheDocument();

    rerender(<BacklogItemDetailModal isOpen item={item} onClose={vi.fn()} />);
    expect(screen.getByTestId('backlog-detail-deploy')).toBeInTheDocument();
    expect(screen.queryByTestId('create-breakout-room-dialog')).not.toBeInTheDocument();
  });

  it('ignores Escape while the deploy is submitting', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.createRoom.mockReturnValue(new Promise(() => {}));
    render(<BacklogItemDetailModal isOpen item={makeBacklogItem('backlog')} onClose={onClose} />);

    await user.click(screen.getByTestId('backlog-detail-deploy'));
    await user.click(screen.getByTestId('create-breakout-room-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('create-breakout-room-submit')).toHaveAttribute('aria-busy', 'true')
    );

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.getByTestId('create-breakout-room-dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
