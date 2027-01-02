import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChildList } from './EphemeralChildList';
import type { EphemeralChild } from './types';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

const { mockStatuses, mockUseQueries } = vi.hoisted(() => {
  const statuses = new Map<string, ChatroomStatus | Error>();
  return {
    mockStatuses: statuses,
    mockUseQueries: vi.fn((queries: Record<string, unknown>) =>
      Object.fromEntries(Object.keys(queries).map((id) => [id, statuses.get(id)]))
    ),
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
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
  useQueries: mockUseQueries,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionMutation: () => vi.fn(async () => undefined),
  useSessionId: () => ['session-1', () => {}],
}));

function child(id: string, overrides: Partial<EphemeralChild> = {}): EphemeralChild {
  const completed = overrides.completed ?? false;
  return {
    chatroomId: id as EphemeralChild['chatroomId'],
    name: `${id} copy`,
    type: 'ephemeral',
    phase: 'ready',
    missingParent: false,
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    createdAt: 1,
    ...overrides,
  };
}

function status(): ChatroomStatus {
  return {
    chatroomId: 'ready-id',
    activityStatus: 'working',
    state: 'active',
    remoteAgentStatus: 'running',
    canStop: true,
  };
}

function rowIds(): (string | null)[] {
  return screen
    .getAllByTestId('ephemeral-child-row')
    .map((row) => row.getAttribute('data-chatroom-id'));
}

describe('EphemeralChildList', () => {
  beforeEach(() => {
    mockStatuses.clear();
    mockUseQueries.mockClear();
  });

  it('hides completed children and keeps active children in query order', () => {
    render(
      <EphemeralChildList
        children={[
          child('completed-id', { completed: true, cleanupState: 'failed' }),
          child('ready-id'),
          child('preparing-id', { phase: 'preparing' }),
          child('completed-pending-id', { completed: true, cleanupState: 'pending' }),
        ]}
        density="nested"
        onOpen={vi.fn()}
      />
    );

    expect(rowIds()).toEqual(['ready-id', 'preparing-id']);
  });

  it('renders no rows when every child is completed', () => {
    render(
      <EphemeralChildList
        children={[
          child('completed-pending-id', { completed: true, cleanupState: 'pending' }),
          child('completed-finished-id', { completed: true }),
        ]}
        density="nested"
        onOpen={vi.fn()}
      />
    );

    expect(screen.queryAllByTestId('ephemeral-child-row')).toEqual([]);
  });

  it('passes the status for each child to its row', () => {
    mockStatuses.set('ready-id', status());

    render(
      <EphemeralChildList
        children={[child('ready-id'), child('idle-id', { createdAt: 2 })]}
        density="nested"
        onOpen={vi.fn()}
      />
    );

    const rows = screen.getAllByTestId('ephemeral-child-row');
    const workingRow = rows.find((row) => row.getAttribute('data-chatroom-id') === 'ready-id');
    const idleRow = rows.find((row) => row.getAttribute('data-chatroom-id') === 'idle-id');

    expect(workingRow?.querySelector('[data-testid="ephemeral-child-dot"]')).toHaveClass(
      'bg-chatroom-status-info'
    );
    expect(idleRow?.querySelector('[data-testid="ephemeral-child-dot"]')).toHaveClass(
      'bg-chatroom-text-muted'
    );
    expect(
      workingRow?.querySelector('[aria-label="Stop agents and command runs"]')
    ).toBeInTheDocument();
    expect(idleRow?.querySelector('[aria-label="Stop agents and command runs"]')).toBeNull();
  });

  it('updates the activity dot when the status subscription changes', () => {
    mockStatuses.set('ready-id', status());
    const children = [child('ready-id')];
    const element = <EphemeralChildList children={children} density="nested" onOpen={vi.fn()} />;
    const { rerender } = render(element);
    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-status-info');
    const initialQueries = mockUseQueries.mock.lastCall?.[0];

    mockStatuses.set('ready-id', { ...status(), activityStatus: 'active' });
    rerender(<EphemeralChildList children={children} density="panel" onOpen={vi.fn()} />);

    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-status-success');
    expect(mockUseQueries.mock.lastCall?.[0]).toBe(initialQueries);
  });

  it('keeps the loading dot and no agent controls when a status read fails', () => {
    mockStatuses.set('ready-id', new Error('status unavailable'));
    render(<EphemeralChildList children={[child('ready-id')]} density="nested" onOpen={vi.fn()} />);
    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-text-muted');
    expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
  });

  it('renders the same active rows at panel density and hides completed children', () => {
    render(
      <EphemeralChildList
        children={[child('completed-id', { completed: true }), child('ready-id')]}
        density="panel"
        onOpen={vi.fn()}
      />
    );

    expect(rowIds()).toEqual(['ready-id']);
    for (const row of screen.getAllByTestId('ephemeral-child-row')) {
      expect(row).toHaveAttribute('data-density', 'panel');
    }
  });
});
