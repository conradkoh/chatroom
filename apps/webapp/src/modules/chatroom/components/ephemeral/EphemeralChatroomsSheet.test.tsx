import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChatroomsSheet } from './EphemeralChatroomsSheet';
import { MASKED_BRANCH } from './ephemeralRowState';
import type { EphemeralChild } from './types';
import { PrivacyModeProvider, usePrivacyMode } from '../../context/PrivacyModeContext';
import { PrivacyModeToggle } from '../PrivacyModeToggle';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

const {
  mockQueryState,
  mockPush,
  mockDeleteChild,
  mockRetrySetup,
  mockRetryCleanup,
  mockSetSensitive,
  mockOpenChange,
  mockNewChatroom,
  mockComplete,
  mockStatuses,
} = vi.hoisted(() => ({
  mockQueryState: {
    value: undefined as EphemeralChild[] | undefined,
    error: null as Error | null,
  },
  mockPush: vi.fn(),
  // The real session mutations return promises, so the doubles must too.
  mockDeleteChild: vi.fn(async () => undefined),
  mockRetrySetup: vi.fn(async () => undefined),
  mockRetryCleanup: vi.fn(async () => undefined),
  mockSetSensitive: vi.fn(async () => ({ sensitive: true })),
  mockOpenChange: vi.fn(),
  mockNewChatroom: vi.fn(),
  mockComplete: vi.fn(async () => ({ success: true, disabledPromptCount: 0 })),
  mockStatuses: new Map<string, ChatroomStatus>(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listEphemeralChildren: { name: 'listEphemeralChildren' },
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
      markAsRead: { name: 'markAsRead' },
      markAsUnread: { name: 'markAsUnread' },
      setSensitive: { name: 'setSensitive' },
      rename: { name: 'rename' },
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

const SESSION_MUTATIONS = {
  retryEphemeralChatroom: mockRetrySetup,
  deleteEphemeralChatroom: mockDeleteChild,
  markAsRead: vi.fn(async () => undefined),
  markAsUnread: vi.fn(async () => undefined),
  setSensitive: mockSetSensitive,
  rename: vi.fn(async () => ({ success: true, name: 'Renamed' })),
  retryEphemeralCompletionCleanup: mockRetryCleanup,
  complete: mockComplete,
  stopAllCommandRunsForChatroom: vi.fn(async () => undefined),
  applyTopAgentFavorites: vi.fn(async () => undefined),
  requestChatroomAgentOperation: vi.fn(async () => ({ requested: [{}], skipped: [], failed: [] })),
};

vi.mock('convex/react', () => ({
  useConvex: () => ({
    query: vi.fn(async () => ({ activeTeam: null, workspaceCount: 1, offers: [] })),
  }),
  useQueries: (queries: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, mockStatuses.get(id)])),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: { name: string }, args: unknown) => {
    if (ref.name !== 'listEphemeralChildren' || args === 'skip') return undefined;
    if (mockQueryState.error) throw mockQueryState.error;
    return mockQueryState.value;
  },
  useSessionMutation: (ref: { name: keyof typeof SESSION_MUTATIONS }) =>
    SESSION_MUTATIONS[ref.name],
  useSessionId: () => ['session-1', () => {}],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const PARENT_ID = 'parent-1' as EphemeralChild['chatroomId'];

const PHASES = [
  ['preparing', 'Preparing'],
  ['starting', 'Starting'],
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
    completed: false,
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    createdAt: 1,
    ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
    ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
  };
}

function renderSheet(
  overrides: {
    newChatroomDisabled?: boolean;
    newChatroomReason?: string;
    onNewChatroom?: () => void;
  } = {}
) {
  return render(
    <EphemeralChatroomsSheet
      open
      onOpenChange={mockOpenChange}
      parentChatroomId={PARENT_ID}
      parentName="Demo Room"
      newChatroomDisabled={overrides.newChatroomDisabled ?? false}
      newChatroomReason={overrides.newChatroomReason}
      onNewChatroom={overrides.onNewChatroom ?? mockNewChatroom}
    />
  );
}

/** Reads the shared privacy state for the header toggle, like `ChatroomDashboard` does. */
function HeaderPrivacyToggle() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return <PrivacyModeToggle privacyModeActive={privacyModeActive} onToggle={togglePrivacyMode} />;
}

function renderSheetInChatroom() {
  return render(
    <PrivacyModeProvider>
      <HeaderPrivacyToggle />
      <EphemeralChatroomsSheet
        open
        onOpenChange={mockOpenChange}
        parentChatroomId={PARENT_ID}
        parentName="Demo Room"
        newChatroomDisabled={false}
        onNewChatroom={mockNewChatroom}
      />
    </PrivacyModeProvider>
  );
}

describe('EphemeralChatroomsSheet', () => {
  beforeEach(() => {
    localStorage.clear();
    mockQueryState.value = undefined;
    mockQueryState.error = null;
    mockPush.mockClear();
    mockDeleteChild.mockClear();
    mockRetrySetup.mockClear();
    mockRetryCleanup.mockReset();
    mockRetryCleanup.mockResolvedValue(undefined);
    mockOpenChange.mockClear();
    mockNewChatroom.mockClear();
    mockComplete.mockClear();
    mockComplete.mockResolvedValue({ success: true, disabledPromptCount: 0 });
    mockStatuses.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  it('renders the footer action in the loading, empty, error, and rows states', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const states: Record<string, EphemeralChild[] | undefined | Error> = {
      loading: undefined,
      empty: [],
      error: new Error('children read failed'),
      rows: [child('ready-id', 'ready', 'Ready copy')],
    };

    for (const [state, value] of Object.entries(states)) {
      mockQueryState.error = value instanceof Error ? value : null;
      mockQueryState.value = value instanceof Error ? undefined : value;
      const view = renderSheet();

      const button = screen.getByTestId('ephemeral-sheet-new');
      expect(button, state).toHaveTextContent('New Ephemeral Chatroom');
      expect(button, state).toBeEnabled();
      expect(button, state).toHaveClass('h-11', 'w-full');
      expect(button.querySelector('svg.lucide-plus'), state).not.toBeNull();
      view.unmount();
    }
    consoleError.mockRestore();
  });

  it('closes the sheet and opens the dialog on the footer action', () => {
    mockQueryState.value = [];
    renderSheet();

    fireEvent.click(screen.getByTestId('ephemeral-sheet-new'));

    expect(mockOpenChange).toHaveBeenCalledWith(false);
    expect(mockNewChatroom).toHaveBeenCalledTimes(1);
    expect(mockOpenChange.mock.invocationCallOrder[0]).toBeLessThan(
      mockNewChatroom.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
  });

  it('disables the footer action and shows the reason when ineligible', () => {
    mockQueryState.value = [];
    renderSheet({
      newChatroomDisabled: true,
      newChatroomReason: 'The workspace host is offline.',
    });

    const button = screen.getByTestId('ephemeral-sheet-new');
    expect(button).toBeDisabled();
    expect(screen.getByTestId('ephemeral-sheet-new-reason')).toHaveTextContent(
      'The workspace host is offline.'
    );
    fireEvent.click(button);
    expect(mockOpenChange).not.toHaveBeenCalled();
    expect(mockNewChatroom).not.toHaveBeenCalled();
  });

  it('renders the empty state and keeps the Close button reachable', () => {
    mockQueryState.value = [];
    renderSheet();

    expect(screen.getByText('Ephemeral chatrooms')).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-sheet-empty')).toBeInTheDocument();
    expect(screen.getByText('No ephemeral chatrooms yet.')).toBeInTheDocument();
    expect(screen.getByText('Tap New Ephemeral Chatroom to start one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('renders one panel row per child with no Ready word', () => {
    mockQueryState.value = [
      child('ready-id', 'ready'),
      ...PHASES.map(([phase]) => child(`${phase}-id`, phase)),
    ];
    renderSheet();

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toHaveAttribute('data-density', 'panel');
    }
    expect(
      screen
        .getAllByTestId('ephemeral-child-row')
        .find((candidate) => candidate.getAttribute('data-phase') === 'ready')
        ?.querySelector('[data-testid="ephemeral-child-state"]')
    ).toBeNull();

    for (const [phase, word] of PHASES) {
      const row = screen
        .getAllByTestId('ephemeral-child-row')
        .find((candidate) => candidate.getAttribute('data-phase') === phase);
      expect(row).toBeDefined();
      expect(row?.querySelector('[data-testid="ephemeral-child-state"]')).toHaveTextContent(word);
    }
  });

  it('renders the ready activity dot, Stop and Restart from the status', () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    mockStatuses.set('ready-id', {
      chatroomId: 'ready-id',
      activityStatus: 'working',
      state: 'active',
      remoteAgentStatus: 'running',
      canStop: true,
    });
    renderSheet();

    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-status-info');
    expect(screen.getByRole('button', { name: 'Stop agents and command runs' })).toHaveClass(
      'h-11',
      'w-11'
    );
    expect(screen.getByRole('button', { name: 'Restart agents' })).toBeInTheDocument();
  });

  it('renders the failure line for failed and delete-failed children', () => {
    mockQueryState.value = [
      child('failed-id', 'failed'),
      child('delete-failed-id', 'delete-failed'),
    ];
    renderSheet();

    const lines = screen.getAllByTestId('ephemeral-child-failure');
    expect(lines.map((line) => line.textContent)).toEqual([
      'Workspace copy failed',
      'Host is not connected. Start it, then retry.',
    ]);
  });

  it('hides a completed child row and shows failed cleanup recovery instead', () => {
    mockQueryState.value = [
      {
        ...child('completed-id', 'deleting'),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ];
    renderSheet();

    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    expect(screen.queryByTestId('ephemeral-sheet-empty')).toBeNull();
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for deleting copy' })
    ).toHaveClass('h-11');
  });

  it('shows the existing empty state for a parent with only pending completed cleanup', () => {
    mockQueryState.value = [
      {
        ...child('completed-id', 'deleting'),
        completed: true,
        archived: true,
        cleanupState: 'pending',
      },
    ];
    renderSheet();

    expect(screen.getByTestId('ephemeral-sheet-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('ephemeral-cleanup-recovery')).toBeNull();
  });

  it('keeps active rows and failed cleanup recovery together in the sheet', () => {
    mockQueryState.value = [
      child('ready-id', 'ready', 'Ready copy'),
      {
        ...child('completed-id', 'deleting'),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ];
    renderSheet();

    const rows = screen.getAllByTestId('ephemeral-child-row');
    expect(rows.map((row) => row.getAttribute('data-chatroom-id'))).toEqual(['ready-id']);
    expect(rows[0]).not.toHaveTextContent('deleting copy');
    expect(screen.queryByRole('button', { name: 'deleting copy' })).toBeNull();
    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('deleting copy');
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
  });

  it('shows an inline error under a failed cleanup retry and keeps focus on its button', async () => {
    mockRetryCleanup.mockRejectedValueOnce(new Error('offline'));
    mockQueryState.value = [
      {
        ...child('completed-id', 'deleting'),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ];
    renderSheet();
    await waitFor(() => expect(screen.getByTestId('ephemeral-sheet')).toHaveFocus());
    const retry = screen.getByRole('button', { name: 'Retry workspace cleanup for deleting copy' });

    retry.focus();
    fireEvent.click(retry);

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-cleanup-feedback')).toHaveTextContent(
        'Could not retry the workspace cleanup. Try again.'
      )
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not retry the workspace cleanup. Try again.'
    );
    expect(retry).toHaveFocus();
  });

  it('moves focus to Close after an accepted cleanup retry', async () => {
    mockQueryState.value = [
      {
        ...child('completed-id', 'deleting'),
        completed: true,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ];
    renderSheet();

    fireEvent.click(
      screen.getByRole('button', { name: 'Retry workspace cleanup for deleting copy' })
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    expect(mockRetryCleanup).toHaveBeenCalledWith({ chatroomId: 'completed-id' });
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

  it.each([
    ['preparing', 'Preparing'],
    ['starting', 'Starting'],
    ['failed', 'Failed'],
  ] as const)('opens a %s panel row and closes the sheet before navigating', (phase, word) => {
    mockQueryState.value = [child(`${phase}-id`, phase)];
    renderSheet();

    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `${phase} copy, ${word}` }));

    expect(mockOpenChange).toHaveBeenCalledWith(false);
    expect(mockPush).toHaveBeenCalledWith(`/app/chatroom?id=${phase}-id`);
    expect(mockOpenChange.mock.invocationCallOrder[0]).toBeLessThan(
      mockPush.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
  });

  it.each(['preparing', 'starting', 'failed'] as const)(
    'opens a %s panel row with Enter and Space',
    (phase) => {
      mockQueryState.value = [child(`${phase}-id`, phase)];
      renderSheet();

      const row = screen.getByTestId('ephemeral-child-row');
      const region = row.querySelector('[role="button"]') as HTMLElement;
      fireEvent.keyDown(region, { key: 'Enter' });
      fireEvent.keyDown(region, { key: ' ' });

      expect(mockPush).toHaveBeenCalledTimes(2);
      expect(mockPush).toHaveBeenCalledWith(`/app/chatroom?id=${phase}-id`);
      expect(mockOpenChange).toHaveBeenCalledWith(false);
    }
  );

  it.each(['deleting', 'delete-failed'] as const)('does not navigate for a %s child', (phase) => {
    mockQueryState.value = [child(`${phase}-id`, phase)];
    renderSheet();

    const row = screen.getByTestId('ephemeral-child-row');
    expect(row.querySelector('[role="button"]')).toBeNull();
    expect(row.querySelector('[aria-haspopup]')).toBeNull();
    expect(screen.queryByRole('button', { name: /delete ephemeral chatroom/i })).toBeNull();
    fireEvent.click(row);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockOpenChange).not.toHaveBeenCalled();
  });

  it('offers the menu through the three-dot trigger and hides it for deleting children', () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    expect(screen.getByRole('menuitem', { name: 'Mark as Unread' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();

    mockQueryState.value = [child('deleting-id', 'deleting')];
    renderSheet();
    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).toBeNull();
  });

  it('shows the composed child name in the sheet row', async () => {
    mockQueryState.value = [
      {
        ...child('rested-id', 'ready', 'fix-login'),
        branch: 'main',
        rememberedBranch: 'fix-login',
        defaultBranch: 'main',
      },
    ];
    renderSheet();

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-row')).toHaveTextContent('Demo Room · fix-login')
    );
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('main');
    expect(screen.getByTestId('ephemeral-child-branch')).not.toHaveTextContent('(previously');
  });

  it('shows the live branch in the sheet child row and never the previous clause', async () => {
    mockQueryState.value = [
      {
        ...child('rested-id', 'ready', 'Rested copy'),
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      },
    ];
    renderSheet();

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('main')
    );
    expect(screen.getByTestId('ephemeral-child-row')).toHaveTextContent(
      'Demo Room · feat/invoices'
    );
  });

  it('renders the mask for an effectively sensitive child while privacy mode is on', async () => {
    mockQueryState.value = [
      {
        ...child('masked-id', 'ready', 'Masked copy'),
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      },
    ];
    renderSheetInChatroom();

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH)
    );
    expect(document.body.innerHTML).not.toContain('feat/invoices');

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
  });

  it('shows the real branch of an effectively sensitive child when no privacy provider wraps the sheet', () => {
    mockQueryState.value = [
      {
        ...child('masked-id', 'ready', 'Masked copy'),
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      },
    ];
    renderSheet();

    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
  });

  it('shows the real branch of a non-sensitive sheet child with privacy mode on and off', async () => {
    mockQueryState.value = [
      {
        ...child('ready-id', 'ready', 'Ready copy'),
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: false,
      },
    ];
    renderSheetInChatroom();

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices')
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices')
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices')
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).toContain('feat/invoices');
  });

  it('masks a sensitive sheet child only while privacy mode is on', async () => {
    mockQueryState.value = [
      {
        ...child('masked-id', 'ready', 'Masked copy'),
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      },
    ];
    renderSheetInChatroom();

    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH)
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).not.toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices')
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH)
    );
    expect(screen.getByTestId('ephemeral-child-row').innerHTML).not.toContain('feat/invoices');
  });

  it('asks before archiving and Cancel changes nothing', () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockComplete).not.toHaveBeenCalled();
    expect(screen.queryByText('Mark this ephemeral chatroom as complete?')).toBeNull();
  });

  it('confirms exactly one complete call for a ready child', async () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1));
    expect(mockComplete).toHaveBeenCalledWith({ chatroomId: 'ready-id' });
  });

  it('keeps the dialog open with an inline error when complete rejects', async () => {
    mockComplete.mockRejectedValueOnce(new Error('host offline'));
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not mark this chatroom as complete. Try again.'
      );
    });
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();
  });

  it('moves focus to the Close button after a confirmed completion settles', async () => {
    mockQueryState.value = [child('ready-id', 'ready', 'Ready copy')];
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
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
});
