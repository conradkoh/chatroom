import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChildren } from './EphemeralChildren';
import type { EphemeralChild } from './types';

const { mockQueryState, mockPush } = vi.hoisted(() => ({
  mockQueryState: { value: undefined as EphemeralChild[] | undefined, throwError: false },
  mockPush: vi.fn(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listEphemeralChildren: { name: 'listEphemeralChildren' },
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
      markAsRead: { name: 'markAsRead' },
      markAsUnread: { name: 'markAsUnread' },
      complete: { name: 'complete' },
      getLifecycleImpacts: { name: 'getLifecycleImpacts' },
      retryEphemeralCompletionCleanup: { name: 'retryEphemeralCompletionCleanup' },
    },
    commands: { stopAllCommandRunsForChatroom: { name: 'stopAllCommandRunsForChatroom' } },
    agents: {
      applyTopAgentFavorites: { name: 'applyTopAgentFavorites' },
      requestChatroomAgentOperation: { name: 'requestChatroomAgentOperation' },
      getAgentFavoritePlan: { name: 'getAgentFavoritePlan' },
      getChatroomStatus: { name: 'getChatroomStatus' },
    },
  },
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({
    query: vi.fn(async () => ({ activeTeam: null, workspaceCount: 1, offers: [] })),
  }),
  useQueries: (queries: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, undefined])),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: { name: string }, args: unknown) => {
    if (ref.name !== 'listEphemeralChildren' || args === 'skip') return undefined;
    if (mockQueryState.throwError) throw new Error('children read failed');
    return mockQueryState.value;
  },
  useSessionMutation: () => vi.fn(async () => undefined),
  useSessionId: () => ['session-1', () => {}],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

function child(id: string, name: string, createdAt: number): EphemeralChild {
  return {
    chatroomId: id as EphemeralChild['chatroomId'],
    name,
    type: 'ephemeral',
    phase: 'ready',
    missingParent: false,
    completed: false,
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    createdAt,
  };
}

const PARENT_ID = 'parent-1' as EphemeralChild['chatroomId'];

describe('EphemeralChildren', () => {
  beforeEach(() => {
    mockQueryState.value = undefined;
    mockQueryState.throwError = false;
    mockPush.mockClear();
  });

  it('renders nothing while the query is loading', () => {
    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    expect(screen.queryByTestId('ephemeral-children')).toBeNull();
  });

  it('renders nothing and no placeholder for an empty parent', () => {
    mockQueryState.value = [];
    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    expect(screen.queryByTestId('ephemeral-children')).toBeNull();
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
  });

  it('renders nothing for a rejected read and logs no error into the row', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.throwError = true;

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    expect(screen.queryByTestId('ephemeral-children')).toBeNull();
    expect(screen.queryByText(/children read failed/i)).toBeNull();
    consoleError.mockRestore();
  });

  it('renders one named group with the children in query order', () => {
    mockQueryState.value = [child('child-2', 'Newest copy', 2), child('child-1', 'Older copy', 1)];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(group).toBeInTheDocument();
    expect(group).toHaveClass('ml-4', 'border-l', 'border-chatroom-border');

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-chatroom-id', 'child-2');
    expect(rows[1]).toHaveAttribute('data-chatroom-id', 'child-1');
    expect(screen.getByText('Newest copy')).toBeInTheDocument();
    expect(screen.getByText('Older copy')).toBeInTheDocument();
  });

  it('hides completed children and renders a recovery item for failed cleanup', () => {
    mockQueryState.value = [
      child('active-id', 'Active copy', 3),
      {
        ...child('completed-failed', 'Completed copy', 2),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
      {
        ...child('completed-pending', 'Pending copy', 1),
        completed: true,
        archived: true,
        cleanupState: 'pending',
      },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows).toHaveLength(1);
    expect(rows.map((row) => row.getAttribute('data-chatroom-id'))).toEqual(['active-id']);
    expect(screen.getByText('Active copy')).toBeInTheDocument();
    expect(screen.queryByText('Pending copy')).toBeNull();
    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('Completed copy');
    expect(rows[0]).not.toHaveTextContent('Completed copy');
    const recovery = screen.getByRole('group', { name: 'Failed workspace cleanup' });
    expect(recovery).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for Completed copy' })
    ).toBeInTheDocument();
  });

  it('renders no group for a parent with only completed pending or finished children', () => {
    mockQueryState.value = [
      {
        ...child('completed-pending', 'Pending copy', 1),
        completed: true,
        archived: true,
        cleanupState: 'pending',
      },
      { ...child('completed-finished', 'Finished copy', 2), completed: true, archived: true },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    expect(screen.queryByTestId('ephemeral-children')).toBeNull();
    expect(screen.queryByTestId('ephemeral-cleanup-recovery')).toBeNull();
  });

  it.each([
    ['preparing', 'Preparing'],
    ['starting', 'Starting'],
    ['failed', 'Failed'],
  ] as const)('opens a %s child on click, Enter and Space', (phase, word) => {
    mockQueryState.value = [
      {
        ...child(`child-${phase}`, `${phase} copy`, 1),
        phase,
        ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
      },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);
    const region = screen.getByRole('button', { name: `${phase} copy, ${word}` });

    fireEvent.click(region);
    fireEvent.keyDown(region, { key: 'Enter' });
    fireEvent.keyDown(region, { key: ' ' });

    expect(mockPush).toHaveBeenCalledTimes(3);
    for (let call = 0; call < 3; call += 1) {
      expect(mockPush.mock.calls[call]).toEqual([`/app/chatroom?id=child-${phase}`]);
    }
  });

  it('hands the open click to the parent surface when it supplies onSelect', () => {
    mockQueryState.value = [child('child-1', 'Child copy', 1)];
    const onSelect = vi.fn();

    render(<EphemeralChildren parentChatroomId={PARENT_ID} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Child copy' }));

    expect(onSelect).toHaveBeenCalledWith('child-1');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each(['deleting', 'delete-failed'] as const)('keeps a %s child non-openable', (phase) => {
    mockQueryState.value = [
      {
        ...child(`child-${phase}`, `${phase} copy`, 1),
        phase,
        ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
      },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    const row = screen.getByTestId('ephemeral-child-row');
    expect(row.querySelector('[role="button"]')).toBeNull();
    expect(row.querySelector('[aria-haspopup]')).toBeNull();
    expect(row.querySelector('[tabindex]')).toBeNull();
    fireEvent.click(row);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows the composed child name when the parent display name is passed', () => {
    mockQueryState.value = [
      {
        ...child('child-1', 'fix-login', 1),
        branch: 'main',
        rememberedBranch: 'fix-login',
      },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} parentDisplayName="my-project" />);

    expect(screen.getByTestId('ephemeral-child-row')).toHaveTextContent('my-project · fix-login');
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('main');
  });

  it('renders only the recovery block when every completed child failed cleanup', () => {
    mockQueryState.value = [
      {
        ...child('completed-failed', 'Completed copy', 2),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    expect(screen.queryAllByTestId('ephemeral-child-row')).toEqual([]);
    expect(screen.getByRole('group', { name: 'Ephemeral chatrooms' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('Completed copy');
  });
});
