import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChatroomsSheet } from './EphemeralChatroomsSheet';
import type { EphemeralChild } from './types';

const { mockQueryState, mockPush, mockDeleteChild, mockRetrySetup, mockOpenChange } = vi.hoisted(
  () => ({
    mockQueryState: {
      value: undefined as EphemeralChild[] | undefined,
      error: null as Error | null,
    },
    mockPush: vi.fn(),
    // The real session mutations return promises, so the doubles must too.
    mockDeleteChild: vi.fn(async () => undefined),
    mockRetrySetup: vi.fn(async () => undefined),
    mockOpenChange: vi.fn(),
  })
);

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listEphemeralChildren: { name: 'listEphemeralChildren' },
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => {
    if (mockQueryState.error) throw mockQueryState.error;
    return mockQueryState.value;
  },
  useSessionMutation: (ref: { name: string }) =>
    ref.name === 'retryEphemeralChatroom' ? mockRetrySetup : mockDeleteChild,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const PARENT_ID = 'parent-1' as EphemeralChild['chatroomId'];

const PHASES = [
  ['preparing', 'Preparing'],
  ['starting', 'Starting'],
  ['ready', 'Ready'],
  ['failed', 'Failed'],
  ['deleting', 'Deleting'],
  ['delete-failed', 'Delete failed'],
] as const;

function child(id: string, phase: EphemeralChild['phase'], name = `${phase} copy`): EphemeralChild {
  return {
    chatroomId: id as EphemeralChild['chatroomId'],
    name,
    type: 'ephemeral',
    phase,
    missingParent: false,
    archived: false,
    hasUnread: false,
    createdAt: 1,
    ...(phase === 'failed'
      ? { errorCategory: 'docker-unavailable' as const, failedStep: 'prepare-image' as const }
      : {}),
    ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
  };
}

function renderSheet() {
  render(
    <EphemeralChatroomsSheet
      open
      onOpenChange={mockOpenChange}
      parentChatroomId={PARENT_ID}
      parentName="Demo Room"
    />
  );
}

describe('EphemeralChatroomsSheet', () => {
  beforeEach(() => {
    mockQueryState.value = undefined;
    mockQueryState.error = null;
    mockPush.mockClear();
    mockDeleteChild.mockClear();
    mockRetrySetup.mockClear();
    mockOpenChange.mockClear();
  });

  it('renders the header and three skeleton rows while the read resolves', () => {
    renderSheet();

    expect(screen.getByText('Ephemeral chatrooms')).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-sheet-parent')).toHaveTextContent('Demo Room');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    const loading = screen.getByTestId('ephemeral-sheet-loading');
    expect(loading).toHaveAttribute('aria-busy', 'true');
    expect(loading).toHaveAttribute('aria-label', 'Loading ephemeral chatrooms');
    expect(loading.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
  });

  it('renders the empty state and keeps the Close button reachable', () => {
    mockQueryState.value = [];
    renderSheet();

    expect(screen.getByText('Ephemeral chatrooms')).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-sheet-empty')).toBeInTheDocument();
    expect(screen.getByText('No ephemeral chatrooms yet.')).toBeInTheDocument();
    expect(
      screen.getByText('Run New Ephemeral Chatroom from the Command Palette.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('renders the six phase words and the panel density on one row per child', () => {
    mockQueryState.value = PHASES.map(([phase]) => child(`${phase}-id`, phase));
    renderSheet();

    expect(screen.getByText('Ephemeral chatrooms')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toHaveAttribute('data-density', 'panel');
    }
    for (const [phase, word] of PHASES) {
      const row = screen
        .getAllByTestId('ephemeral-child-row')
        .find((candidate) => candidate.getAttribute('data-phase') === phase);
      expect(row).toBeDefined();
      expect(row?.querySelector('[data-testid="ephemeral-child-state"]')).toHaveTextContent(word);
    }
  });

  it('renders the failure line for failed and delete-failed children', () => {
    mockQueryState.value = [
      child('failed-id', 'failed'),
      child('delete-failed-id', 'delete-failed'),
    ];
    renderSheet();

    const lines = screen.getAllByTestId('ephemeral-child-failure');
    expect(lines.map((line) => line.textContent)).toEqual([
      'Docker unavailable · Prepare the image',
      'Host is not connected. Start it, then retry.',
    ]);
  });

  it('opens a ready child and closes the sheet before navigating', () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Ready copy' }));

    expect(mockOpenChange).toHaveBeenCalledWith(false);
    expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=ready-id');
    expect(mockOpenChange.mock.invocationCallOrder[0]).toBeLessThan(
      mockPush.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
  });

  it.each(['preparing', 'starting', 'deleting'] as const)(
    'does not navigate nor act for a %s child',
    (phase) => {
      mockQueryState.value = [child(`${phase}-id`, phase)];
      renderSheet();

      expect(screen.queryByRole('button', { name: new RegExp(`^${phase} copy$`) })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete ephemeral chatroom' })).toBeNull();
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockOpenChange).not.toHaveBeenCalled();
    }
  );

  it('asks before deleting and Cancel changes nothing', () => {
    mockQueryState.value = [child('ready-id', 'ready')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    expect(screen.getByText('Delete ephemeral chatroom?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockDeleteChild).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete ephemeral chatroom?')).toBeNull();
  });

  it('confirms exactly one delete call for a ready child', () => {
    mockQueryState.value = [child('ready-id', 'ready')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    expect(mockDeleteChild).toHaveBeenCalledTimes(1);
    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'ready-id' });
  });

  it('retries a failed setup and a failed delete through their own actions', () => {
    mockQueryState.value = [
      child('failed-id', 'failed'),
      child('delete-failed-id', 'delete-failed'),
    ];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry delete' }));

    expect(mockRetrySetup).toHaveBeenCalledWith({ chatroomId: 'failed-id' });
    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'delete-failed-id' });
  });

  it('moves focus to the Close button after a confirmed delete settles', async () => {
    mockQueryState.value = [child('ready-id', 'ready')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
  });

  it('moves focus to the Close button even when the delete rejects', async () => {
    mockQueryState.value = [child('ready-id', 'ready')];
    mockDeleteChild.mockRejectedValueOnce(new Error('host offline'));
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    expect(mockDeleteChild).toHaveBeenCalledTimes(1);
  });

  it('shows the error state for a rejected read and recovers through Try again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.error = new Error('children read failed');
    renderSheet();

    expect(screen.getByText('Ephemeral chatrooms')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-sheet-error')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load ephemeral chatrooms.');
    expect(screen.getByText('Check your connection and try again.')).toBeInTheDocument();

    mockQueryState.error = null;
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(screen.getByText('Ready copy')).toBeInTheDocument());
    expect(screen.queryByTestId('ephemeral-sheet-error')).toBeNull();
    consoleError.mockRestore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
});
