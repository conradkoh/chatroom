import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChildRow } from './EphemeralChildRow';
import { MASKED_BRANCH } from './ephemeralRowState';
import type { EphemeralChild } from './types';
import { PrivacyModeProvider } from '../../context/PrivacyModeContext';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { contextMenuPositionerStyle, domRect } from '@/test-utils';

const {
  mockRetrySetup,
  mockDeleteChild,
  mockMarkAsRead,
  mockMarkAsUnread,
  mockSetSensitive,
  mockRetryCleanup,
  mockComplete,
  mockRename,
} = vi.hoisted(() => ({
  // The real session mutations return promises, so the doubles must too.
  mockRetrySetup: vi.fn(async () => undefined),
  mockDeleteChild: vi.fn(async () => undefined),
  mockMarkAsRead: vi.fn(async () => undefined),
  mockMarkAsUnread: vi.fn(async () => undefined),
  mockSetSensitive: vi.fn(async () => ({ sensitive: true })),
  mockRetryCleanup: vi.fn(async () => undefined),
  mockComplete: vi.fn(async () => ({ success: true, disabledPromptCount: 0 })),
  mockRename: vi.fn(async () => ({ success: true, name: 'Beta copy' })),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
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
  markAsRead: mockMarkAsRead,
  markAsUnread: mockMarkAsUnread,
  setSensitive: mockSetSensitive,
  rename: mockRename,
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
    Object.fromEntries(Object.keys(queries).map((id) => [id, undefined])),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionMutation: (ref: { name: keyof typeof SESSION_MUTATIONS }) =>
    SESSION_MUTATIONS[ref.name],
  useSessionId: () => ['session-1', () => {}],
}));

function child(overrides: Partial<EphemeralChild> = {}): EphemeralChild {
  const completed = overrides.completed ?? false;
  return {
    chatroomId: 'child-1' as EphemeralChild['chatroomId'],
    name: 'Alpha copy',
    type: 'ephemeral',
    phase: 'preparing',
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

function status(overrides: Partial<ChatroomStatus> = {}): ChatroomStatus {
  return {
    chatroomId: 'child-1',
    activityStatus: 'working',
    state: 'active',
    remoteAgentStatus: 'running',
    canStop: true,
    ...overrides,
  };
}

function renderRow(
  overrides: Partial<EphemeralChild> = {},
  options: {
    onOpen?: () => void;
    status?: ChatroomStatus | undefined;
    density?: 'nested' | 'panel' | 'listing';
    activeChatroomId?: string;
    privacyModeActive?: boolean;
    parentDisplayName?: string;
  } = {}
) {
  const onOpen = options.onOpen ?? vi.fn();
  localStorage.setItem('chatroom:privacy-mode', JSON.stringify(options.privacyModeActive ?? true));
  render(
    <PrivacyModeProvider>
      <EphemeralChildRow
        child={child(overrides)}
        status={options.status}
        density={options.density}
        activeChatroomId={options.activeChatroomId}
        parentDisplayName={options.parentDisplayName}
        onOpen={onOpen}
      />
    </PrivacyModeProvider>
  );
  return { onOpen };
}

function row() {
  return screen.getByTestId('ephemeral-child-row');
}

function nameRegion() {
  return row().querySelector('[role="button"]');
}

function openContextMenu() {
  fireEvent.contextMenu(screen.getByText('Alpha copy'));
}

/**
 * Give the row root a 200x28 rect and leave every other element at its jsdom zero
 * rect. A `--anchor-width: 200px` reading then proves the menu anchors to the row root.
 */
function stubRowRect() {
  vi.spyOn(row(), 'getBoundingClientRect').mockReturnValue(domRect(16, 320, 200, 28));
}

describe('EphemeralChildRow', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const mock of Object.values(SESSION_MUTATIONS)) mock.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches the completed nested row target markup', () => {
    renderRow({ completed: true, phase: 'deleting', cleanupState: 'pending' });

    expect(row()).toMatchInlineSnapshot(`
      <div
        data-chatroom-id="child-1"
        data-cleanup-state="pending"
        data-completed="true"
        data-density="nested"
        data-phase="deleting"
        data-testid="ephemeral-child-row"
      >
        <div
          class="group/child pl-3 pr-3 py-1.5 flex items-center gap-2 border-b border-chatroom-border border-l-2 border-l-transparent bg-chatroom-bg-ephemeral"
          data-slot="context-menu-trigger"
        >
          <span
            aria-hidden="true"
            class="w-1.5 h-1.5 flex-shrink-0 bg-chatroom-text-muted opacity-40"
            data-testid="ephemeral-child-dot"
          />
          <div
            aria-label="Alpha copy, Completed"
            class="flex min-w-0 flex-1 items-center gap-2 cursor-pointer"
            role="button"
            tabindex="0"
          >
            <span
              class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary"
            >
              Alpha copy
            </span>
            <span
              class="flex-shrink-0 text-[9px] font-bold uppercase tracking-wide text-chatroom-text-muted"
              data-testid="ephemeral-child-state"
            >
              Completed
            </span>
          </div>
          <span
            class="flex flex-shrink-0 items-center gap-0.5"
          />
        </div>
        <p
          class="pl-3 pr-3 pb-1.5 text-[9px] uppercase tracking-wide text-chatroom-text-muted truncate"
          data-cleanup-state="pending"
          data-testid="ephemeral-child-cleanup"
        >
          Removing the copied workspace…
        </p>
      </div>
    `);
  });

  it('matches the completed listing row target markup', () => {
    renderRow(
      { completed: true, phase: 'deleting', cleanupState: 'pending' },
      { density: 'listing' }
    );

    expect(row()).toMatchInlineSnapshot(`
      <div
        data-chatroom-id="child-1"
        data-cleanup-state="pending"
        data-completed="true"
        data-density="listing"
        data-phase="deleting"
        data-testid="ephemeral-child-row"
      >
        <div
          class="group/child flex min-h-11 items-center gap-2 px-3 py-2 bg-chatroom-bg-ephemeral"
        >
          <span
            aria-hidden="true"
            class="w-1.5 h-1.5 flex-shrink-0 bg-chatroom-text-muted opacity-40"
            data-testid="ephemeral-child-dot"
          />
          <div
            aria-label="Alpha copy, Completed"
            class="flex min-w-0 flex-1 items-center gap-2 cursor-pointer"
            role="button"
            tabindex="0"
          >
            <span
              class="min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary"
            >
              Alpha copy
            </span>
            <span
              class="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
              data-testid="ephemeral-child-state"
            >
              Completed
            </span>
          </div>
          <span
            class="flex shrink-0 items-center gap-0.5"
          >
            <button
              aria-expanded="false"
              aria-haspopup="menu"
              aria-label="Chatroom actions"
              class="flex h-7 w-7 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary"
              data-slot="dropdown-menu-trigger"
              id="base-ui-_r_a_"
              tabindex="0"
              type="button"
            >
              <svg
                aria-hidden="true"
                class="lucide lucide-ellipsis-vertical"
                fill="none"
                height="14"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                viewBox="0 0 24 24"
                width="14"
                xmlns="http://www.w3.org/2000/svg"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="1"
                />
                <circle
                  cx="12"
                  cy="5"
                  r="1"
                />
                <circle
                  cx="12"
                  cy="19"
                  r="1"
                />
              </svg>
            </button>
          </span>
        </div>
        <p
          class="px-3 pb-2 text-xs leading-4 text-chatroom-text-muted line-clamp-2"
          data-cleanup-state="pending"
          data-testid="ephemeral-child-cleanup"
        >
          Removing the copied workspace…
        </p>
      </div>
    `);
  });

  it('matches the nested row target markup with a branch', () => {
    renderRow({ phase: 'ready', branch: 'feat/invoices' });

    expect(row()).toMatchInlineSnapshot(`
      <div
        data-chatroom-id="child-1"
        data-density="nested"
        data-phase="ready"
        data-testid="ephemeral-child-row"
      >
        <div
          class="group/child pl-3 pr-3 py-1.5 flex items-center gap-2 border-b border-chatroom-border border-l-2 border-l-transparent bg-chatroom-bg-ephemeral"
          data-slot="context-menu-trigger"
        >
          <span
            aria-hidden="true"
            class="w-1.5 h-1.5 flex-shrink-0 bg-chatroom-text-muted opacity-40"
            data-testid="ephemeral-child-dot"
          />
          <div
            aria-label="Alpha copy"
            class="flex min-w-0 flex-1 items-center gap-2 cursor-pointer"
            role="button"
            tabindex="0"
          >
            <span
              class="flex min-w-0 flex-1 flex-col"
            >
              <span
                class="min-w-0 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary"
              >
                Alpha copy
              </span>
              <span
                class="flex min-w-0 items-center gap-1 leading-3 text-[9px] font-mono uppercase tracking-wider text-chatroom-text-secondary"
              >
                <svg
                  aria-hidden="true"
                  class="lucide lucide-git-branch shrink-0 text-chatroom-text-muted"
                  fill="none"
                  height="10"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  viewBox="0 0 24 24"
                  width="10"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <line
                    x1="6"
                    x2="6"
                    y1="3"
                    y2="15"
                  />
                  <circle
                    cx="18"
                    cy="6"
                    r="3"
                  />
                  <circle
                    cx="6"
                    cy="18"
                    r="3"
                  />
                  <path
                    d="M18 9a9 9 0 0 1-9 9"
                  />
                </svg>
                <span
                  class="min-w-0 flex-1 truncate"
                  data-testid="ephemeral-child-branch"
                >
                  feat/invoices
                </span>
              </span>
            </span>
          </div>
          <span
            class="flex flex-shrink-0 items-center gap-0.5"
          />
        </div>
      </div>
    `);
  });

  it('renders no state word on a ready row', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    expect(screen.queryByTestId('ephemeral-child-state')).toBeNull();
  });

  it.each([
    ['preparing', 'Preparing'],
    ['starting', 'Starting'],
    ['deleting', 'Deleting'],
  ] as const)('renders %s as the amber pulsing dot and one word', (phase, word) => {
    renderRow({ phase });

    const dot = screen.getByTestId('ephemeral-child-dot');
    expect(dot).toHaveClass('bg-chatroom-status-warning');
    expect(dot).toHaveClass('animate-chatroom-status-pulse');
    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent(word);
  });

  it('maps the ready dot from the activity status', () => {
    const { unmount } = render(
      <EphemeralChildRow child={child({ phase: 'ready' })} status={status()} onOpen={vi.fn()} />
    );
    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-status-info');
    unmount();

    render(
      <EphemeralChildRow
        child={child({ phase: 'ready' })}
        status={status({ activityStatus: 'idle', remoteAgentStatus: 'none', canStop: false })}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-text-muted');
  });

  it('falls back to the muted loading dot when the status is absent', () => {
    renderRow({ phase: 'ready' });

    expect(screen.getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-text-muted');
    expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start agents' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restart agents' })).toBeNull();
  });

  it('renders Stop and Restart while agents run', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    expect(screen.getByRole('button', { name: 'Stop agents and command runs' })).toHaveClass(
      'w-5',
      'h-5'
    );
    expect(screen.getByRole('button', { name: 'Restart agents' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start agents' })).toBeNull();
  });

  it('stops agents and command runs through the normal controls', async () => {
    const { onOpen } = renderRow({ phase: 'ready' }, { status: status() });
    fireEvent.click(screen.getByRole('button', { name: 'Stop agents and command runs' }));
    await waitFor(() =>
      expect(SESSION_MUTATIONS.requestChatroomAgentOperation).toHaveBeenCalledWith({
        chatroomId: 'child-1',
        operation: 'stop',
      })
    );
    expect(SESSION_MUTATIONS.stopAllCommandRunsForChatroom).toHaveBeenCalledWith({
      chatroomId: 'child-1',
    });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('checks favourites before starting agents', async () => {
    renderRow(
      { phase: 'ready' },
      { status: status({ remoteAgentStatus: 'none', canStop: false }) }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start agents' }));
    await waitFor(() =>
      expect(SESSION_MUTATIONS.requestChatroomAgentOperation).toHaveBeenCalledWith({
        chatroomId: 'child-1',
        operation: 'start',
      })
    );
  });

  it('reports a restart failure under the acting child', async () => {
    SESSION_MUTATIONS.requestChatroomAgentOperation.mockRejectedValueOnce(
      new Error('Host is offline')
    );
    renderRow({ phase: 'ready' }, { status: status() });
    fireEvent.click(screen.getByRole('button', { name: 'Restart agents' }));
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-feedback')).toHaveTextContent(
        'Failed to restart agents'
      )
    );
    expect(SESSION_MUTATIONS.requestChatroomAgentOperation).toHaveBeenCalledWith({
      chatroomId: 'child-1',
      operation: 'restart',
    });
  });

  it('renders Start when no agent runs', () => {
    renderRow(
      { phase: 'ready' },
      { status: status({ activityStatus: 'idle', remoteAgentStatus: 'none', canStop: false }) }
    );

    expect(screen.getByRole('button', { name: 'Start agents' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
  });

  it('renders no agent control outside a ready child', () => {
    for (const phase of ['preparing', 'starting', 'failed', 'deleting', 'delete-failed'] as const) {
      const { unmount } = render(<EphemeralChildRow child={child({ phase })} onOpen={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Start agents' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Restart agents' })).toBeNull();
      unmount();
    }

    render(
      <EphemeralChildRow
        child={child({ phase: 'ready', completed: true })}
        status={status()}
        onOpen={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restart agents' })).toBeNull();
  });

  it('renders Retry setup and Retry delete and no trash', () => {
    const { unmount } = render(
      <EphemeralChildRow
        child={child({ phase: 'failed', errorCategory: 'workspace-copy-failed' })}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete ephemeral chatroom/i })).toBeNull();
    unmount();

    render(
      <EphemeralChildRow
        child={child({ phase: 'delete-failed', deleteError: 'host-offline' })}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Retry delete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete ephemeral chatroom/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry setup' })).toBeNull();
  });

  it('retries a failed setup through the setup mutation', () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));

    expect(mockRetrySetup).toHaveBeenCalledWith({ chatroomId: 'child-1' });
    expect(mockDeleteChild).not.toHaveBeenCalled();
  });

  it('retries a failed delete through the delete mutation', () => {
    renderRow({ phase: 'delete-failed', deleteError: 'host-offline' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry delete' }));

    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'child-1' });
    expect(mockRetrySetup).not.toHaveBeenCalled();
  });

  it('reports a failed setup retry inline', async () => {
    mockRetrySetup.mockRejectedValueOnce(new Error('conflict'));
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));

    await waitFor(() => {
      expect(screen.getByTestId('ephemeral-child-feedback')).toHaveTextContent(
        'Could not retry the setup. Try again.'
      );
    });
  });

  it('reports a failed delete retry inline', async () => {
    mockDeleteChild.mockRejectedValueOnce(new Error('conflict'));
    renderRow({ phase: 'delete-failed', deleteError: 'host-offline' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry delete' }));

    await waitFor(() => {
      expect(screen.getByTestId('ephemeral-child-feedback')).toHaveTextContent(
        'Could not retry the delete. Try again.'
      );
    });
  });

  it('renders the unread square when hasUnread', () => {
    renderRow({ phase: 'ready', hasUnread: true }, { status: status() });

    expect(row().querySelector('.bg-chatroom-accent')).toBeInTheDocument();
  });

  it('opens the context menu with Mark as Unread and Mark as Complete', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    openContextMenu();

    expect(screen.getByRole('menuitem', { name: 'Mark as Unread' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
  });

  it('shows a neutral Mark as Complete item with a red CheckCircle icon in the context menu', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    openContextMenu();

    const completeItem = screen.getByRole('menuitem', { name: 'Mark as Complete' });
    expect(completeItem).not.toHaveClass('text-chatroom-status-error');
    const icon = completeItem.querySelector('svg');
    expect(icon).toHaveClass('lucide-circle-check-big');
    expect(icon).toHaveClass('text-chatroom-status-error');
    const sensitive = screen.getByRole('menuitem', { name: 'Mark as Sensitive' });
    expect(sensitive.querySelector('svg')).not.toHaveClass('text-chatroom-status-error');
  });

  it.each(['panel', 'listing'] as const)(
    'shows a neutral Mark as Complete item with a red CheckCircle icon in the %s dropdown menu',
    (density) => {
      renderRow({ phase: 'ready' }, { status: status(), density });

      fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));

      const completeItem = screen.getByRole('menuitem', { name: 'Mark as Complete' });
      expect(completeItem).not.toHaveClass('text-chatroom-status-error');
      const icon = completeItem.querySelector('svg');
      expect(icon).toHaveClass('lucide-circle-check-big');
      expect(icon).toHaveClass('text-chatroom-status-error');
      const sensitive = screen.getByRole('menuitem', { name: 'Mark as Sensitive' });
      expect(sensitive.querySelector('svg')).not.toHaveClass('text-chatroom-status-error');
    }
  );

  it('offers Mark as Read when the child is unread', () => {
    renderRow({ phase: 'ready', hasUnread: true }, { status: status() });

    openContextMenu();

    expect(screen.getByRole('menuitem', { name: 'Mark as Read' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Unread' })).toBeNull();
  });

  it('labels the nested sensitive item from the child own flag and its target state icon', () => {
    renderRow({ phase: 'ready', sensitive: false }, { status: status() });
    openContextMenu();
    const mark = screen.getByRole('menuitem', { name: 'Mark as Sensitive' });
    expect(mark.querySelector('.lucide-eye-off')).not.toBeNull();
    expect(mark.querySelector('svg')).toHaveAttribute('width', '14');
    cleanup();

    renderRow({ phase: 'ready', sensitive: true }, { status: status() });
    openContextMenu();
    const clear = screen.getByRole('menuitem', { name: 'Clear Sensitive Mark' });
    expect(clear.querySelector('.lucide-eye')).not.toBeNull();
    expect(clear.querySelector('svg')).toHaveAttribute('width', '14');
  });

  it('calls setSensitive with the flipped own value from the nested menu', async () => {
    renderRow({ phase: 'ready', sensitive: false }, { status: status() });
    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Sensitive' }));
    await waitFor(() =>
      expect(mockSetSensitive).toHaveBeenCalledWith({ chatroomId: 'child-1', sensitive: true })
    );
    cleanup();

    mockSetSensitive.mockClear();
    renderRow({ phase: 'ready', sensitive: true }, { status: status() });
    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear Sensitive Mark' }));
    await waitFor(() =>
      expect(mockSetSensitive).toHaveBeenCalledWith({ chatroomId: 'child-1', sensitive: false })
    );
  });

  it.each(['panel', 'listing'] as const)(
    'offers the sensitive item in the %s dropdown menu',
    async (density) => {
      renderRow({ phase: 'ready', sensitive: true }, { status: status(), density });

      fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
      expect(screen.getByRole('menuitem', { name: 'Clear Sensitive Mark' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Mark as Sensitive' })).toBeNull();

      fireEvent.click(screen.getByRole('menuitem', { name: 'Clear Sensitive Mark' }));
      await waitFor(() =>
        expect(mockSetSensitive).toHaveBeenCalledWith({ chatroomId: 'child-1', sensitive: false })
      );
    }
  );

  it.each(['nested', 'panel', 'listing'] as const)(
    'renders the mask and no raw branch anywhere in the %s row',
    (density) => {
      renderRow(
        { phase: 'ready', branch: 'feat/invoices', effectiveSensitive: true },
        { status: status(), density }
      );

      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH);
      expect(row().textContent).not.toContain('feat/invoices');
      expect(row().outerHTML).not.toContain('feat/invoices');
      for (const element of [row(), ...row().querySelectorAll('*')]) {
        for (const attribute of element.getAttributeNames()) {
          expect(element.getAttribute(attribute)).not.toContain('feat/invoices');
        }
      }
    }
  );

  it.each(['nested', 'panel', 'listing'] as const)(
    'shows the real branch of a sensitive %s row when privacy mode is off',
    (density) => {
      renderRow(
        { phase: 'ready', branch: 'feat/invoices', effectiveSensitive: true },
        { status: status(), density, privacyModeActive: false }
      );

      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
      expect(row().outerHTML).toContain('feat/invoices');
    }
  );

  it('shows the real branch of a sensitive row when no privacy provider wraps it', () => {
    render(
      <EphemeralChildRow
        child={child({ phase: 'ready', branch: 'feat/invoices', effectiveSensitive: true })}
        status={status()}
        onOpen={vi.fn()}
      />
    );

    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
  });

  it('shows the real branch of a non-sensitive row with privacy mode on and off', () => {
    renderRow(
      { phase: 'ready', branch: 'feat/invoices', effectiveSensitive: false },
      { status: status(), privacyModeActive: true }
    );
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
    cleanup();

    renderRow(
      { phase: 'ready', branch: 'feat/invoices', effectiveSensitive: false },
      { status: status(), privacyModeActive: false }
    );
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
  });

  it('shows the live branch only in every density and never the previous clause', () => {
    for (const density of ['nested', 'panel', 'listing'] as const) {
      cleanup();
      renderRow(
        {
          phase: 'ready',
          branch: 'main',
          rememberedBranch: 'feat/invoices',
          defaultBranch: 'main',
        },
        { status: status(), density }
      );
      const label = screen.getByTestId('ephemeral-child-branch');
      expect(label).toHaveTextContent('main');
      expect(label).not.toHaveTextContent('(previously');
      expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
    }
  });

  it('keeps a long live branch in the same single truncate span', () => {
    const long = `feature/${'a'.repeat(40)}`;
    renderRow({ phase: 'ready', branch: long }, { status: status() });
    const label = screen.getByTestId('ephemeral-child-branch');
    expect(label).toHaveTextContent(long);
    expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
  });

  it('shows the composed name in all three densities with the live branch line', () => {
    for (const density of ['nested', 'panel', 'listing'] as const) {
      cleanup();
      renderRow(
        {
          phase: 'ready',
          name: 'fix-login',
          branch: 'main',
          rememberedBranch: 'fix-login',
        },
        { status: status(), density, parentDisplayName: 'my-project' }
      );
      expect(row()).toHaveTextContent('my-project · fix-login');
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('main');
      expect(screen.getByTestId('ephemeral-child-branch')).not.toHaveTextContent('(previously');
    }
  });

  it('keeps the accessible name as the displayed name plus the phase word', () => {
    renderRow(
      {
        phase: 'preparing',
        name: 'fix-login',
        branch: 'main',
        rememberedBranch: 'fix-login',
      },
      { status: status(), density: 'nested', parentDisplayName: 'my-project' }
    );
    expect(
      screen.getByRole('button', { name: 'my-project · fix-login, Preparing' })
    ).toBeInTheDocument();
  });

  it('masks the branch part of the composed name and keeps the parent name', () => {
    renderRow(
      {
        phase: 'ready',
        name: 'fix-login',
        branch: 'main',
        rememberedBranch: 'fix-login',
        effectiveSensitive: true,
      },
      {
        status: status(),
        density: 'nested',
        parentDisplayName: 'my-project',
        privacyModeActive: true,
      }
    );
    expect(row()).toHaveTextContent(`my-project · ${MASKED_BRANCH}`);
    expect(row().innerHTML).not.toContain('fix-login');
  });

  it('hides Rename Chat while the name is composed and keeps it in the fallback', () => {
    renderRow(
      { phase: 'ready', name: 'fix-login', branch: 'main', rememberedBranch: 'fix-login' },
      { status: status(), parentDisplayName: 'my-project' }
    );
    fireEvent.contextMenu(screen.getByText('my-project · fix-login'));
    expect(screen.queryByRole('menuitem', { name: 'Rename Chat' })).toBeNull();
    cleanup();
    renderRow(
      { phase: 'ready', name: 'fix-login', branch: 'main', rememberedBranch: 'fix-login' },
      { status: status(), parentDisplayName: undefined }
    );
    fireEvent.contextMenu(screen.getByText('fix-login'));
    expect(screen.getByRole('menuitem', { name: 'Rename Chat' })).toBeInTheDocument();
  });

  it('shows Mark as Sensitive for an inherited mask while its branch stays masked', () => {
    renderRow(
      {
        phase: 'ready',
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      },
      { status: status() }
    );

    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH);
    openContextMenu();
    expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Clear Sensitive Mark' })).toBeNull();
  });

  it('keeps the old mark state and reports a failed sensitive write inline', async () => {
    mockSetSensitive.mockRejectedValueOnce(new Error('offline'));
    renderRow({ phase: 'ready', branch: 'feat/invoices', sensitive: false }, { status: status() });

    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() => {
      const feedback = screen.getByTestId('ephemeral-child-feedback');
      expect(feedback).toHaveAttribute('role', 'alert');
      expect(feedback).toHaveTextContent('Could not update the sensitive mark. Try again.');
    });
    expect(screen.queryByText(MASKED_BRANCH)).toBeNull();
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('ephemeral-child-feedback')).toBeNull();

    openContextMenu();
    expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
  });

  it('opens no menu for deleting and delete-failed but offers the sensitive item on completed rows', () => {
    for (const overrides of [
      { phase: 'deleting' as const },
      { phase: 'delete-failed' as const, deleteError: 'host-offline' },
    ]) {
      const { unmount } = render(<EphemeralChildRow child={child(overrides)} onOpen={vi.fn()} />);
      fireEvent.contextMenu(screen.getByText('Alpha copy'));
      expect(screen.queryByRole('menuitem')).toBeNull();
      unmount();
    }

    render(
      <EphemeralChildRow
        child={child({ phase: 'deleting', completed: true, cleanupState: 'pending' })}
        onOpen={vi.fn()}
      />
    );
    fireEvent.contextMenu(screen.getByText('Alpha copy'));
    expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
  });

  describe('right-click rename', () => {
    async function openRenameEditor() {
      openContextMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename Chat' }));
      return screen.getByLabelText('Chatroom name') as HTMLInputElement;
    }

    it('nested menu shows rename first', () => {
      renderRow();
      openContextMenu();
      expect(screen.getByRole('menuitem', { name: 'Rename Chat' })).toBeInTheDocument();
      expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Rename Chat');
    });

    it('nested rename saves without opening', async () => {
      const { onOpen } = renderRow();
      const input = await openRenameEditor();
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: 'Beta copy' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() =>
        expect(mockRename).toHaveBeenCalledWith({ chatroomId: 'child-1', name: 'Beta copy' })
      );
      expect(mockRename).toHaveBeenCalledTimes(1);
      expect(onOpen).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByLabelText('Chatroom name')).toBeNull());
    });

    it('completed child renames with no completion item', () => {
      renderRow({ completed: true });
      openContextMenu();
      expect(screen.getByRole('menuitem', { name: 'Rename Chat' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
    });

    it('deleting child has no rename', () => {
      renderRow({ phase: 'deleting' });
      openContextMenu();
      expect(screen.queryByRole('menuitem', { name: 'Rename Chat' })).toBeNull();
      expect(screen.queryByRole('menuitem')).toBeNull();
    });

    it('panel dropdown has no rename', () => {
      renderRow({ phase: 'ready' }, { density: 'panel', status: status() });
      fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
      expect(screen.queryByRole('menuitem', { name: 'Rename Chat' })).toBeNull();
      expect(screen.getByRole('menuitem', { name: 'Mark as Unread' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
    });

    it('failed child rename shows the inline error and keeps the typed value', async () => {
      mockRename.mockRejectedValueOnce(new Error('boom'));
      renderRow({ phase: 'ready' }, { status: status() });
      const input = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Beta copy' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => {
        const feedback = screen.getByTestId('ephemeral-child-feedback');
        expect(feedback).toHaveAttribute('role', 'alert');
        expect(feedback).toHaveTextContent('Could not rename the chatroom. Try again.');
      });
      expect(screen.getByLabelText('Chatroom name')).toHaveValue('Beta copy');
    });

    it('child escape cancels without opening', async () => {
      const { onOpen } = renderRow();
      const input = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Changed' } });
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(mockRename).not.toHaveBeenCalled();
      expect(onOpen).not.toHaveBeenCalled();
    });
  });

  it('completes only after the dialog confirms', async () => {
    renderRow({ phase: 'ready' }, { status: status() });

    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));

    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();
    expect(screen.getByText('Its copied workspace is removed.')).toBeInTheDocument();
    expect(mockComplete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1));
    expect(mockComplete).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });

  it('keeps the dialog open with an inline error when complete rejects', async () => {
    mockComplete.mockRejectedValueOnce(new Error('host refused'));
    renderRow({ phase: 'ready' }, { status: status() });

    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not mark this chatroom as complete. Try again.'
      );
    });
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();
  });

  it('shows the cleanup retry item only for a completed failed cleanup', () => {
    const { unmount } = render(
      <EphemeralChildRow
        child={child({ completed: true, cleanupState: 'failed', deleteError: 'host-offline' })}
        onOpen={vi.fn()}
      />
    );
    openContextMenu();
    expect(screen.getByRole('menuitem', { name: 'Retry workspace cleanup' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry workspace cleanup' }));
    expect(mockRetryCleanup).toHaveBeenCalledWith({ chatroomId: 'child-1' });
    unmount();
  });

  it('renders the cleanup notes with their test id and state', () => {
    const { unmount } = render(
      <EphemeralChildRow
        child={child({ completed: true, phase: 'deleting', cleanupState: 'pending' })}
        onOpen={vi.fn()}
      />
    );
    const pending = screen.getByTestId('ephemeral-child-cleanup');
    expect(pending).toHaveAttribute('data-cleanup-state', 'pending');
    expect(pending).toHaveTextContent('Removing the copied workspace…');
    unmount();

    render(
      <EphemeralChildRow
        child={child({
          completed: true,
          phase: 'delete-failed',
          cleanupState: 'failed',
          deleteError: 'host-offline',
        })}
        onOpen={vi.fn()}
      />
    );
    const failed = screen.getByTestId('ephemeral-child-cleanup');
    expect(failed).toHaveAttribute('data-cleanup-state', 'failed');
    expect(failed).toHaveTextContent('The copied workspace was not removed. The host is offline.');
    expect(screen.queryByTestId('ephemeral-child-failure')).toBeNull();
  });

  it('keeps a completed row navigable and without agent controls', () => {
    const { onOpen } = renderRow({ completed: true }, { status: status() });

    const region = screen.getByRole('button', { name: 'Alpha copy, Completed' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).not.toHaveAttribute('aria-haspopup');
    fireEvent.keyDown(region, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ephemeral-child-state')).toHaveTextContent('Completed');
    expect(screen.queryByRole('button', { name: 'Stop agents and command runs' })).toBeNull();
  });

  it('reports a failed read toggle inline', async () => {
    mockMarkAsUnread.mockRejectedValueOnce(new Error('offline'));
    renderRow({ phase: 'ready' }, { status: status() });

    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Unread' }));

    await waitFor(() => {
      expect(screen.getByTestId('ephemeral-child-feedback')).toHaveTextContent(
        'Could not update the read status. Try again.'
      );
    });
    expect(mockMarkAsUnread).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });

  it('marks an unread child as read through the child mutation', () => {
    renderRow({ phase: 'ready', hasUnread: true });
    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Read' }));
    expect(mockMarkAsRead).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });

  it('reports a failed cleanup retry inline', async () => {
    mockRetryCleanup.mockRejectedValueOnce(new Error('unavailable'));
    renderRow({ completed: true, cleanupState: 'failed' });
    openContextMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry workspace cleanup' }));
    await waitFor(() =>
      expect(screen.getByTestId('ephemeral-child-feedback')).toHaveTextContent(
        'Could not retry the workspace cleanup. Try again.'
      )
    );
  });

  it('returns focus to the name region when Escape closes its menu', async () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' });
    const region = screen.getByRole('button', { name: 'Alpha copy, Failed' });
    region.focus();
    fireEvent.keyDown(region, { key: 'F10', shiftKey: true });
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mark as Complete' }), {
      key: 'Escape',
    });
    await waitFor(() => expect(region).toHaveFocus());
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it.each([
    ['nested', '8', '10'],
    ['listing', '12', '14'],
    ['panel', '12', '14'],
  ] as const)('keeps the target icon sizes at %s density', (density, stopSize, runSize) => {
    renderRow({ phase: 'ready' }, { status: status(), density });
    expect(
      screen.getByRole('button', { name: 'Stop agents and command runs' }).querySelector('svg')
    ).toHaveAttribute('width', stopSize);
    expect(
      screen.getByRole('button', { name: 'Restart agents' }).querySelector('svg')
    ).toHaveAttribute('width', runSize);
  });

  it('renders the panel menu trigger with aria-label Chatroom actions', () => {
    renderRow({ phase: 'ready' }, { status: status(), density: 'panel' });

    expect(screen.getByRole('button', { name: 'Chatroom actions' })).toHaveClass('h-11', 'w-11');
    expect(row().firstElementChild).toHaveClass('min-h-14');
    expect(screen.getByRole('button', { name: 'Stop agents and command runs' })).toHaveClass(
      'w-11',
      'h-11'
    );
  });

  it('matches the listing typography, spacing and 28px controls', () => {
    renderRow({ phase: 'ready' }, { status: status(), density: 'listing' });
    const rowRoot = row();
    expect(rowRoot).toHaveAttribute('data-density', 'listing');
    const rowBox = rowRoot.firstElementChild as HTMLElement;
    expect(rowBox).toHaveClass('min-h-11', 'items-center', 'gap-2', 'px-3', 'py-2');
    expect(rowBox).not.toHaveClass('border-b');
    const name = screen.getByRole('button', { name: 'Alpha copy' }).querySelector('span');
    expect(name).toHaveClass(
      'min-w-0',
      'flex-1',
      'truncate',
      'text-xs',
      'font-bold',
      'uppercase',
      'tracking-wide',
      'text-chatroom-text-primary'
    );
    const stop = screen.getByRole('button', { name: 'Stop agents and command runs' });
    expect(stop).toHaveClass('w-7', 'h-7');
    expect(stop.querySelector('svg')).toHaveAttribute('width', '12');
    const restart = screen.getByRole('button', { name: 'Restart agents' });
    expect(restart).toHaveClass('w-7', 'h-7');
    expect(restart.querySelector('svg')).toHaveAttribute('width', '14');
    const menu = screen.getByRole('button', { name: 'Chatroom actions' });
    expect(menu).toHaveClass('h-7', 'w-7');
    expect(menu.querySelector('svg')).toHaveAttribute('width', '14');
  });

  it('uses the label and body tiers for the listing state word and note', () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' }, { density: 'listing' });
    expect(screen.getByTestId('ephemeral-child-state')).toHaveClass(
      'text-[10px]',
      'font-bold',
      'uppercase',
      'tracking-wider',
      'text-chatroom-status-error'
    );
    expect(screen.getByTestId('ephemeral-child-failure')).toHaveClass(
      'px-3',
      'pb-2',
      'text-xs',
      'leading-4',
      'text-chatroom-text-muted',
      'line-clamp-2'
    );
    const retry = screen.getByRole('button', { name: 'Retry setup' });
    expect(retry).toHaveClass('h-7', 'w-7');
    expect(retry.querySelector('svg')).toHaveAttribute('width', '14');
  });

  it('uses a 28px listing start control with a 14px icon', () => {
    renderRow(
      { phase: 'ready' },
      { status: status({ remoteAgentStatus: 'stopped', canStop: false }), density: 'listing' }
    );

    const start = screen.getByRole('button', { name: 'Start agents' });
    expect(start).toHaveClass('w-7', 'h-7');
    expect(start.querySelector('svg')).toHaveAttribute('width', '14');
  });

  it('keeps the unread square inside the listing identity region', () => {
    renderRow({ phase: 'ready', hasUnread: true }, { status: status(), density: 'listing' });

    const marker = row().querySelector('.bg-chatroom-accent') as HTMLElement;
    expect(marker).toHaveClass('w-1.5', 'h-1.5', 'flex-shrink-0');
    expect(screen.getByRole('button', { name: 'Alpha copy' })).toContainElement(marker);
  });

  it('offers the listing row menu and keeps deleting rows non-focusable', () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' }, { density: 'listing' });

    expect(nameRegion()).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Chatroom actions' })).toBeInTheDocument();

    cleanup();
    renderRow({ phase: 'deleting' }, { density: 'listing' });

    expect(nameRegion()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).toBeNull();
  });

  it('keeps the listing row unhighlighted when its child is open', () => {
    renderRow(
      { phase: 'ready' },
      { status: status(), density: 'listing', activeChatroomId: 'child-1' }
    );

    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-hover');
    expect(row().firstElementChild).not.toHaveClass('border-l-2');
  });

  it('labels preparing and starting rows with their phase word and no aria-haspopup', () => {
    for (const [phase, word] of [
      ['preparing', 'Preparing'],
      ['starting', 'Starting'],
    ] as const) {
      renderRow({ phase });

      const region = screen.getByRole('button', { name: `Alpha copy, ${word}` });
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region).not.toHaveAttribute('aria-haspopup');
      cleanup();
    }
  });

  it('describes the warning on a starting row whose identity is navigable', () => {
    renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });

    const region = screen.getByRole('button', { name: 'Alpha copy, Starting' });
    expect(region).not.toHaveAttribute('aria-haspopup');
    expect(region).toHaveAccessibleDescription('GitHub CLI is not installed on the host');
  });

  it.each(['preparing', 'starting', 'failed'] as const)(
    'opens the room with Enter and Space on a %s row and opens no menu',
    (phase) => {
      const { onOpen } = renderRow({
        phase,
        ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
      });
      const word =
        phase === 'preparing' ? 'Preparing' : phase === 'starting' ? 'Starting' : 'Failed';
      const region = screen.getByRole('button', { name: `Alpha copy, ${word}` });

      fireEvent.keyDown(region, { key: 'Enter' });
      fireEvent.keyDown(region, { key: ' ' });

      expect(onOpen).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('menuitem')).toBeNull();
    }
  );

  it('opens the menu with Shift+F10 and the context-menu key', () => {
    renderRow({ phase: 'ready' }, { status: status() });
    const region = screen.getByRole('button', { name: 'Alpha copy' });

    fireEvent.keyDown(region, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mark as Complete' }), {
      key: 'Escape',
    });

    fireEvent.keyDown(region, { key: 'ContextMenu' });
    expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
  });

  it('keeps Enter on a navigable row opening the room and not the menu', () => {
    const { onOpen } = renderRow({ phase: 'ready' }, { status: status() });
    const region = screen.getByRole('button', { name: 'Alpha copy' });

    fireEvent.keyDown(region, { key: 'Enter' });
    fireEvent.click(region);

    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it.each([
    [
      'Shift+F10',
      (region: HTMLElement) => fireEvent.keyDown(region, { key: 'F10', shiftKey: true }),
    ],
    [
      'the context-menu key',
      (region: HTMLElement) => fireEvent.keyDown(region, { key: 'ContextMenu' }),
    ],
  ])('anchors the row menu to the row when %s opens it', async (_gesture, openRowMenu) => {
    renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });
    stubRowRect();

    openRowMenu(screen.getByRole('button', { name: 'Alpha copy, Starting' }));

    await waitFor(() => {
      const style = contextMenuPositionerStyle();
      expect(style).toContain('--anchor-width: 200px');
      expect(style).toContain('--anchor-height: 28px');
    });
  });

  it('anchors the row menu at the pointer on a right click', async () => {
    renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });
    stubRowRect();

    fireEvent.contextMenu(screen.getByText('Alpha copy'), { clientX: 40, clientY: 340 });

    await waitFor(() => {
      const style = contextMenuPositionerStyle();
      expect(style).toContain('--anchor-width: 0px');
      expect(style).toContain('--anchor-height: 0px');
      expect(style).toContain('--transform-origin: 1px 334px');
    });
  });

  it('returns to the pointer anchor after a row-opened menu closes', async () => {
    renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });
    stubRowRect();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Alpha copy, Starting' }), {
      key: 'F10',
      shiftKey: true,
    });
    await waitFor(() => expect(contextMenuPositionerStyle()).toContain('--anchor-width: 200px'));

    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mark as Complete' }), {
      key: 'Escape',
    });
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());

    fireEvent.contextMenu(screen.getByText('Alpha copy'), { clientX: 40, clientY: 340 });
    await waitFor(() => expect(contextMenuPositionerStyle()).toContain('--anchor-width: 0px'));
  });

  it('gives deleting and delete-failed rows no tab stop and no aria-haspopup', () => {
    for (const overrides of [
      { phase: 'deleting' as const },
      { phase: 'delete-failed' as const, deleteError: 'host-offline' },
    ]) {
      const { unmount } = render(<EphemeralChildRow child={child(overrides)} onOpen={vi.fn()} />);
      expect(nameRegion()).toBeNull();
      expect(row().querySelector('[aria-haspopup]')).toBeNull();
      expect(row().querySelector('[tabindex]')).toBeNull();
      unmount();
    }
  });

  it('does not make the panel row focusable when it is not navigable', () => {
    renderRow({ phase: 'deleting' }, { density: 'panel' });

    expect(nameRegion()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).toBeNull();
  });

  it.each([
    ['git-missing', 'Git is not installed on the host'],
    ['gh-missing', 'GitHub CLI is not installed on the host'],
    ['gh-unauthenticated', 'GitHub CLI is not signed in on the host'],
    ['gh-check-failed', 'Host GitHub sign-in could not be used'],
  ] as const)('renders the %s warning label on a ready row', (code, label) => {
    renderRow({ phase: 'ready', credentialWarning: code });

    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveTextContent(label);
  });

  it('renders the warning while starting on an openable row', () => {
    const { onOpen } = renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });

    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveTextContent(
      'GitHub CLI is not installed on the host'
    );
    const region = screen.getByRole('button', { name: 'Alpha copy, Starting' });
    expect(region).not.toHaveAttribute('aria-haspopup');
    expect(region).toHaveAccessibleDescription('GitHub CLI is not installed on the host');
    expect(screen.queryByTestId('ephemeral-child-failure')).toBeNull();
    fireEvent.click(region);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('hides the warning for preparing, deleting and delete-failed', () => {
    for (const phase of ['preparing', 'deleting', 'delete-failed'] as const) {
      render(
        <EphemeralChildRow
          child={child({
            phase,
            credentialWarning: 'gh-missing',
            ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
          })}
          onOpen={vi.fn()}
        />
      );
      expect(screen.queryByTestId('ephemeral-child-credential-warning')).toBeNull();
      cleanup();
    }
  });

  it('shows only the failure line when a failed row also carries a code', () => {
    renderRow({
      phase: 'failed',
      errorCategory: 'workspace-copy-failed',
      credentialWarning: 'git-missing',
    });

    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent(
      'Workspace copy failed'
    );
    expect(screen.queryByTestId('ephemeral-child-credential-warning')).toBeNull();
    expect(screen.queryByText('Git is not installed on the host')).toBeNull();
  });

  it('never renders the raw code', () => {
    renderRow({ phase: 'ready', credentialWarning: 'gh-unauthenticated' });

    const line = screen.getByTestId('ephemeral-child-credential-warning');
    expect(line).not.toHaveTextContent('gh-unauthenticated');
  });

  it('keeps the ready row name and activation, and joins the warning as its description', () => {
    const { onOpen } = renderRow({ phase: 'ready', credentialWarning: 'gh-missing' });

    const row = screen.getByRole('button', { name: 'Alpha copy' });
    expect(row).toHaveAccessibleDescription('GitHub CLI is not installed on the host');

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);

    // The row stays as the only tab stop. The completion action stays in its menu.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByTestId('ephemeral-child-credential-warning')).not.toHaveAttribute(
      'tabindex'
    );
  });

  it('adds the same metadata line in both densities without touching the row box', () => {
    renderRow({ phase: 'ready', credentialWarning: 'gh-missing' });
    expect(screen.getByTestId('ephemeral-child-row').firstElementChild).toHaveClass('py-1.5');
    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveClass(
      'pl-3',
      'pr-3',
      'pb-1.5',
      'text-[9px]',
      'truncate'
    );

    cleanup();
    render(
      <EphemeralChildRow
        child={child({ phase: 'ready', credentialWarning: 'gh-missing' })}
        onOpen={vi.fn()}
        density="panel"
      />
    );
    expect(screen.getByTestId('ephemeral-child-row').firstElementChild).toHaveClass('min-h-14');
    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveClass(
      'px-4',
      'pb-2',
      'text-[11px]',
      'line-clamp-2'
    );
  });

  it('marks the active nested row with the sidebar active tokens', () => {
    renderRow({ phase: 'ready' }, { status: status(), activeChatroomId: 'child-1' });

    expect(row().firstElementChild).toHaveClass(
      'bg-chatroom-bg-hover',
      'border-l-2',
      'border-l-chatroom-accent'
    );
  });

  it('replaces the resting ephemeral tint when the nested row is active', () => {
    renderRow({ phase: 'ready' }, { status: status(), activeChatroomId: 'child-1' });

    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-ephemeral');
  });

  it('gives a resting nested row the ephemeral background instead of the hover background', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    expect(row().firstElementChild).toHaveClass('bg-chatroom-bg-ephemeral', 'border-l-transparent');
    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-hover');
  });

  it('gives a listing row the ephemeral background', () => {
    renderRow({ phase: 'ready' }, { status: status(), density: 'listing' });

    expect(row().firstElementChild).toHaveClass('bg-chatroom-bg-ephemeral');
    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-hover');
  });

  it('keeps a resting panel row free of the ephemeral background', () => {
    renderRow({ phase: 'ready' }, { status: status(), density: 'panel' });

    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-ephemeral');
  });

  it('keeps the panel row unchanged when its child is open', () => {
    renderRow(
      { phase: 'ready' },
      { status: status(), density: 'panel', activeChatroomId: 'child-1' }
    );

    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-hover');
    expect(row().firstElementChild).not.toHaveClass('bg-chatroom-bg-ephemeral');
    expect(row().firstElementChild).not.toHaveClass('border-l-2');
  });

  it('defaults to the nested density', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    expect(row()).toHaveAttribute('data-density', 'nested');
  });

  it('exposes the completed and cleanup state on the row', () => {
    renderRow({ completed: true, cleanupState: 'pending', phase: 'deleting' });

    expect(row()).toHaveAttribute('data-completed', 'true');
    expect(row()).toHaveAttribute('data-cleanup-state', 'pending');
  });

  it('names a child that has no name yet with the fallback copy', () => {
    renderRow({ phase: 'ready', name: '' }, { status: status() });

    expect(screen.getByRole('button', { name: 'Ephemeral chatroom' })).toBeInTheDocument();
    expect(screen.getByText('Ephemeral chatroom')).toBeInTheDocument();
  });

  it('renders the same branch label text in all three densities', () => {
    for (const density of ['nested', 'panel', 'listing'] as const) {
      cleanup();
      renderRow({ phase: 'ready', branch: 'feat/invoices' }, { status: status(), density });

      const label = screen.getByTestId('ephemeral-child-branch');
      expect(label).toHaveTextContent('feat/invoices');
      expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
      expect(row()).toHaveAttribute('data-density', density);
    }
  });

  it('renders detached HEAD and never the literal HEAD', () => {
    renderRow({ phase: 'ready', branch: 'HEAD' }, { status: status() });

    const label = screen.getByTestId('ephemeral-child-branch');
    expect(label).toHaveTextContent('detached HEAD');
    expect(label).not.toHaveTextContent(/^HEAD$/);
  });

  it('renders no branch element or placeholder when no branch is known', () => {
    renderRow({ phase: 'ready' }, { status: status() });

    expect(screen.queryByTestId('ephemeral-child-branch')).toBeNull();
    expect(screen.queryByText(/no branch|unknown/i)).toBeNull();
  });

  it('renders no branch element for preparing, starting and completed rows with a branch', () => {
    for (const phase of ['preparing', 'starting'] as const) {
      cleanup();
      renderRow({ phase, branch: 'feat/invoices' });
      expect(screen.queryByTestId('ephemeral-child-branch')).toBeNull();
    }
    cleanup();
    renderRow({ phase: 'ready', completed: true, branch: 'feat/invoices' });
    expect(screen.queryByTestId('ephemeral-child-branch')).toBeNull();
  });

  it('renders the branch for failed, deleting and delete-failed rows', () => {
    for (const phase of ['failed', 'deleting', 'delete-failed'] as const) {
      cleanup();
      renderRow({ phase, branch: 'fix/login' });
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('fix/login');
    }
  });

  it('applies the density branch classes in each density', () => {
    const cases = [
      [
        'nested',
        'flex min-w-0 items-center gap-1 leading-3 text-[9px] font-mono uppercase tracking-wider text-chatroom-text-secondary',
      ],
      [
        'panel',
        'flex min-w-0 items-center gap-1.5 leading-4 text-[10px] font-mono uppercase tracking-wider text-chatroom-text-secondary',
      ],
      [
        'listing',
        'flex min-w-0 items-center gap-1 leading-3 text-[10px] font-mono uppercase tracking-wider text-chatroom-text-secondary',
      ],
    ] as const;
    for (const [density, classes] of cases) {
      cleanup();
      renderRow({ phase: 'ready', branch: 'feat/invoices' }, { status: status(), density });

      const label = screen.getByTestId('ephemeral-child-branch');
      expect(label.parentElement).toHaveClass(...classes.split(' '));
      expect(label.previousElementSibling).toHaveClass('shrink-0', 'text-chatroom-text-muted');
    }
  });

  it('keeps the row actions, activation and accessible name unchanged with a branch', () => {
    const { onOpen } = renderRow({ phase: 'ready', branch: 'feat/invoices' }, { status: status() });

    const rowButton = screen.getByRole('button', { name: 'Alpha copy' });
    expect(rowButton).toHaveAttribute('aria-label', 'Alpha copy');
    expect(screen.getByRole('button', { name: 'Stop agents and command runs' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Restart agents' })).toBeVisible();
    const label = screen.getByTestId('ephemeral-child-branch');
    expect(label).not.toHaveAttribute('tabindex');
    expect(label).not.toHaveAttribute('role');
    expect(label.getAttribute('onclick')).toBeNull();

    fireEvent.click(rowButton);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('truncates a long branch and shows it when the branch arrives later', () => {
    const long = `feat/${'a'.repeat(195)}`;
    const { onOpen } = renderRow({ phase: 'ready', branch: long }, { status: status() });
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(long);
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveClass('truncate');
    expect(onOpen).not.toHaveBeenCalled();
    cleanup();

    const { rerender } = render(
      <EphemeralChildRow child={child({ phase: 'ready' })} status={status()} onOpen={vi.fn()} />
    );
    expect(screen.queryByTestId('ephemeral-child-branch')).toBeNull();
    rerender(
      <EphemeralChildRow
        child={child({ phase: 'ready', branch: 'feat/late' })}
        status={status()}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/late');
  });
});
