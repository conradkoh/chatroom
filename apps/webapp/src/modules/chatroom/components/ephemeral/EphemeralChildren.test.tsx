import { render, screen } from '@testing-library/react';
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
      archive: { name: 'archive' },
      getLifecycleImpacts: { name: 'getLifecycleImpacts' },
      retryEphemeralArchiveCleanup: { name: 'retryEphemeralArchiveCleanup' },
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
    archived: false,
    hasUnread: false,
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

  it('renders active children before archived children', () => {
    mockQueryState.value = [
      { ...child('archived-id', 'Archived copy', 3), archived: true },
      child('child-1', 'Active copy', 1),
    ];

    render(<EphemeralChildren parentChatroomId={PARENT_ID} />);

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows.map((row) => row.getAttribute('data-chatroom-id'))).toEqual([
      'child-1',
      'archived-id',
    ]);
  });
});
