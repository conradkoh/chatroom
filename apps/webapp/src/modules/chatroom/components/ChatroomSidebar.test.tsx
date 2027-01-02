import { webcrypto } from 'node:crypto';

import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import type * as ConvexReact from 'convex/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSidebar } from './ChatroomSidebar';
import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';
import type { ChatroomWithStatus } from '../context/ChatroomListingContext';
import { useChatroomListing } from '../context/ChatroomListingContext';
import { PrivacyModeProvider } from '../context/PrivacyModeContext';
import { writeInflightImport } from '../features/transfer/lib/inflightImport';

import type { ChatroomRemoteAgentStatus, ChatroomStatus } from '@/domain/entities/chatroom-status';

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockCompleteChatroom = vi.fn().mockResolvedValue({ success: true, disabledPromptCount: 0 });
const mockRequestChatroomStop = vi.fn().mockResolvedValue({ stopCommandId: 'stop' });
const mockRequestChatroomStart = vi
  .fn()
  .mockResolvedValue({ requested: [{ role: 'planner' }], skipped: [], failed: [] });
const mockRequestChatroomRestart = vi
  .fn()
  .mockResolvedValue({ requested: [{ role: 'planner' }], skipped: [], failed: [] });
const mockStopAllCommandRuns = vi.fn().mockResolvedValue({ stoppedCount: 0 });
const mockMarkAsUnread = vi.fn().mockResolvedValue(undefined);
const mockMarkAsRead = vi.fn().mockResolvedValue(undefined);
const mockSetSensitive = vi.fn().mockResolvedValue({ sensitive: true });
const mockRename = vi.fn().mockResolvedValue({ success: true, name: 'New Name' });
const mockPush = vi.fn();
const mockApplyFavorites = vi.fn();
const mockQueryData: Record<string, unknown> = {};
/** Children returned by the mocked `listEphemeralChildren`, keyed by parent id. */
const mockEphemeralChildren = new Map<string, unknown[]>();

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  useQueries: (
    queries: Record<string, { query: { name: string }; args?: { chatroomId?: string } }>
  ) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query, args }]) => [
        key,
        query.name === 'getChatroomStatus'
          ? mockStatuses.get(args?.chatroomId ?? key)
          : mockQueryData[query.name],
      ])
    ),
  useConvex: () => ({
    query: () => Promise.resolve(undefined),
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1', () => {}],
  useSessionQuery: (queryRef: unknown, args: unknown) => {
    const name = (queryRef as { name?: string }).name;
    if (name === 'getChatroomStatus')
      return mockStatuses.get((args as { chatroomId: string }).chatroomId);
    if (name === 'getLifecycleImpacts') return { impacts: [] };
    if (name === 'listEphemeralChildren') {
      const parentChatroomId = (args as { parentChatroomId: string }).parentChatroomId;
      return mockEphemeralChildren.get(parentChatroomId);
    }
    return undefined;
  },
  useSessionMutation: (mutationRef: unknown) => {
    const ref = mutationRef as { name?: string };
    if (ref && typeof ref === 'object' && 'name' in ref) {
      const name = (ref as { name: string }).name;
      if (name === 'requestChatroomAgentOperation')
        return (args: { operation: string }) => {
          if (args.operation === 'start') return mockRequestChatroomStart(args);
          if (args.operation === 'stop') return mockRequestChatroomStop(args);
          return mockRequestChatroomRestart(args);
        };
      if (name === 'markAsUnread') {
        return mockMarkAsUnread;
      }
      if (name === 'markAsRead') {
        return mockMarkAsRead;
      }
      if (name === 'setSensitive') {
        return mockSetSensitive;
      }
      if (name === 'rename') {
        return mockRename;
      }
      if (name === 'complete') {
        return mockCompleteChatroom;
      }
      if (name === 'stopAllCommandRunsForChatroom') {
        return mockStopAllCommandRuns;
      }
      if (name === 'applyTopAgentFavorites') {
        return mockApplyFavorites;
      }
    }
    return () => {};
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      complete: { name: 'complete' },
      getLifecycleImpacts: { name: 'getLifecycleImpacts' },
      markAsUnread: { name: 'markAsUnread' },
      markAsRead: { name: 'markAsRead' },
      setSensitive: { name: 'setSensitive' },
      rename: { name: 'rename' },
      listEphemeralChildren: { name: 'listEphemeralChildren' },
      getTeamStructureForChatroom: { name: 'getTeamStructureForChatroom' },
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
      retryEphemeralCompletionCleanup: { name: 'retryEphemeralCompletionCleanup' },
    },
    workspaces: {
      listWorkspacesForChatroom: { name: 'listWorkspacesForChatroom' },
    },
    machines: {
      sendCommand: { name: 'sendCommand' },
      getMachineCapabilities: { name: 'getMachineCapabilities' },
    },
    commands: {
      stopAllCommandRunsForChatroom: { name: 'stopAllCommandRunsForChatroom' },
    },
    machineConfigFavorites: {
      getMachineConfigFavorites: { name: 'getMachineConfigFavorites' },
    },
    agents: {
      requestChatroomAgentOperation: { name: 'requestChatroomAgentOperation' },
      getChatroomStatus: { name: 'getChatroomStatus' },
      getAgentFavoritePlan: { name: 'getAgentFavoritePlan' },
      applyTopAgentFavorites: { name: 'applyTopAgentFavorites' },
      saveConfig: { name: 'saveConfig' },
      listStatus: { name: 'listStatus' },
      listLastSentLaunchRequests: { name: 'listLastSentLaunchRequests' },
    },
  },
}));

vi.mock('../context/ChatroomListingContext', () => ({
  useChatroomListing: vi
    .fn()
    .mockReturnValue({ chatrooms: [], isLoading: false, ephemeralChildrenByParentId: new Map() }),
}));

const mockStatuses = new Map<string, ChatroomStatus>();

// ── Helpers ───────────────────────────────────────────────────────────────────

type TestChatroomOverrides = Partial<ChatroomWithStatus> & {
  activityStatus?: ChatroomActivityStatus;
  remoteAgentStatus?: ChatroomRemoteAgentStatus;
};

const makeChatroom = (overrides: TestChatroomOverrides = {}): ChatroomWithStatus => {
  const chatroomId = overrides._id ?? 'chr-1';
  const activityStatus = overrides.activityStatus ?? 'active';
  const remoteAgentStatus = overrides.remoteAgentStatus ?? 'none';
  const {
    activityStatus: _activityStatus,
    remoteAgentStatus: _remoteAgentStatus,
    ...chatroomOverrides
  } = overrides;

  const chatroom: ChatroomWithStatus = {
    _id: chatroomId,
    _creationTime: 1_000_000,
    status: 'active' as const,
    name: 'Test Chat',
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: ['builder'],
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
    lastActivityAt: 1_000_000,
    ...chatroomOverrides,
  };
  mockStatuses.set(chatroomId, makeStatus(chatroomId, activityStatus, remoteAgentStatus));
  return chatroom;
};

function makeStatus(
  chatroomId: string,
  activityStatus: ChatroomActivityStatus,
  remoteAgentStatus: ChatroomRemoteAgentStatus
): ChatroomStatus {
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus,
    canStop: remoteAgentStatus === 'running' || isChatroomStopAvailable(activityStatus),
  };
}

const makeCompletedChatroom = (): ChatroomWithStatus =>
  makeChatroom({
    _id: 'chr-2',
    activityStatus: 'completed',
    status: 'completed',
    name: 'Completed Chat',
  });

const renderSidebar = (chatrooms: ChatroomWithStatus[], activeChatroomId = chatrooms[0]?._id) => {
  (useChatroomListing as ReturnType<typeof vi.fn>).mockReturnValue({
    chatrooms,
    isLoading: false,
    ephemeralChildrenByParentId: new Map(),
  });
  const result = render(
    <PrivacyModeProvider>
      <ChatroomSidebar activeChatroomId={activeChatroomId} />
    </PrivacyModeProvider>
  );
  // Keep the provider mounted on rerender. Dropping it remounts the sidebar
  // and resets its state, which hides highlight bugs.
  const rerenderWithActive = (nextActiveChatroomId: string | undefined) =>
    result.rerender(
      <PrivacyModeProvider>
        <ChatroomSidebar activeChatroomId={nextActiveChatroomId} />
      </PrivacyModeProvider>
    );
  return { ...result, rerenderWithActive };
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ChatroomSidebar', () => {
  beforeEach(() => {
    mockCompleteChatroom.mockReset();
    mockCompleteChatroom.mockResolvedValue({ success: true, disabledPromptCount: 0 });
    mockRequestChatroomStop.mockReset();
    mockRequestChatroomStop.mockResolvedValue({ stopCommandId: 'stop' });
    mockRequestChatroomStart.mockReset();
    mockRequestChatroomStart.mockResolvedValue({
      requested: [{ role: 'planner' }],
      skipped: [],
      failed: [],
    });
    mockRequestChatroomRestart.mockReset();
    mockRequestChatroomRestart.mockResolvedValue({
      requested: [{ role: 'planner' }],
      skipped: [],
      failed: [],
    });
    mockStopAllCommandRuns.mockReset();
    mockStopAllCommandRuns.mockResolvedValue({ stoppedCount: 0 });
    mockMarkAsUnread.mockReset();
    mockMarkAsRead.mockReset();
    mockSetSensitive.mockReset();
    mockSetSensitive.mockResolvedValue({ sensitive: true });
    mockRename.mockReset();
    mockRename.mockResolvedValue({ success: true, name: 'New Name' });
    mockPush.mockReset();
    mockApplyFavorites.mockReset();
    mockApplyFavorites.mockResolvedValue({
      outcome: 'complete',
      appliedCount: 1,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'laptop:/repo',
          role: 'builder',
          outcome: 'saved',
        },
      ],
    });
    mockStatuses.clear();
    mockEphemeralChildren.clear();
    (useChatroomListing as ReturnType<typeof vi.fn>).mockClear();
    vi.stubGlobal('crypto', webcrypto);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders chatroom items in the sidebar', () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);
    expect(screen.getByText('Test Chat')).toBeInTheDocument();
  });

  it('shows a child activity dot, normal controls and the normal menu', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        name: 'Child room',
        type: 'ephemeral',
        phase: 'ready',
        completed: false,
        archived: false,
        hasUnread: true,
        sensitive: false,
        effectiveSensitive: false,
        missingParent: false,
        createdAt: 1,
      },
    ]);
    mockStatuses.set('child-1', makeStatus('child-1', 'working', 'running'));
    vi.mocked(useChatroomListing).mockReturnValue({
      chatrooms: [makeChatroom()],
      isLoading: false,
      ephemeralChildrenByParentId: new Map(),
    } as any);
    render(<ChatroomSidebar />);
    const child = screen.getByTestId('ephemeral-child-row');
    expect(within(child).getByTestId('ephemeral-child-dot')).toHaveClass('bg-chatroom-status-info');
    expect(
      within(child).getByRole('button', { name: 'Stop agents and command runs' })
    ).toBeInTheDocument();
    expect(within(child).getByRole('button', { name: 'Restart agents' })).toBeInTheDocument();
    expect(within(child).queryByTestId('ephemeral-child-state')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete ephemeral chatroom' })).toBeNull();
    fireEvent.contextMenu(within(child).getByText('Child room'));
    expect(screen.getByRole('menuitem', { name: 'Mark as Read' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
  });

  it('renders each parent only its own ephemeral children', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        type: 'ephemeral',
        phase: 'preparing',
        missingParent: false,
        completed: false,
        archived: false,
        hasUnread: false,
        sensitive: false,
        effectiveSensitive: false,
        createdAt: 2,
        name: 'Child of one',
      },
    ]);
    renderSidebar([
      makeChatroom({ _id: 'chr-1', name: 'First Chat' }),
      makeChatroom({ _id: 'chr-2', name: 'Second Chat' }),
    ]);

    expect(screen.getByRole('group', { name: 'Ephemeral chatrooms' })).toBeInTheDocument();
    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(1);
    expect(screen.getByTestId('ephemeral-child-row')).toHaveAttribute(
      'data-chatroom-id',
      'child-1'
    );
    expect(screen.getByText('Child of one')).toBeInTheDocument();
  });

  it('highlights the open ephemeral child row and leaves main rows unhighlighted', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        name: 'Child room',
        type: 'ephemeral',
        phase: 'ready',
        completed: false,
        archived: false,
        hasUnread: false,
        sensitive: false,
        effectiveSensitive: false,
        missingParent: false,
        createdAt: 1,
      },
    ]);
    renderSidebar([makeChatroom()], 'child-1');

    const childRow = screen.getByTestId('ephemeral-child-row');
    const childBody = childRow.querySelector('[class~="group/child"]');
    expect(childBody).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');

    const mainRow = screen.getByText('Test Chat').closest('[role="button"]');
    expect(mainRow).toHaveClass('border-l-transparent');
    expect(mainRow).not.toHaveClass('border-l-chatroom-accent');
  });

  it('highlights an open ephemeral child row under a recent parent', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        name: 'Child room',
        type: 'ephemeral',
        phase: 'ready',
        completed: false,
        archived: false,
        hasUnread: false,
        sensitive: false,
        effectiveSensitive: false,
        missingParent: false,
        createdAt: 1,
      },
    ]);
    renderSidebar(
      [makeChatroom({ activityStatus: 'idle', lastActivityAt: Date.now() })],
      'child-1'
    );

    expect(screen.getByText('Last Day')).toBeInTheDocument();
    const childBody = screen
      .getByTestId('ephemeral-child-row')
      .querySelector('[class~="group/child"]');
    expect(childBody).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');

    const mainRow = screen.getByText('Test Chat').closest('[role="button"]');
    expect(mainRow).toHaveClass('border-l-transparent');
    expect(mainRow).not.toHaveClass('border-l-chatroom-accent');
  });

  it('highlights the open main chatroom row and leaves child rows unhighlighted', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        name: 'Child room',
        type: 'ephemeral',
        phase: 'ready',
        completed: false,
        archived: false,
        hasUnread: false,
        sensitive: false,
        effectiveSensitive: false,
        missingParent: false,
        createdAt: 1,
      },
    ]);
    renderSidebar([makeChatroom()], 'chr-1');

    const mainRow = screen.getByText('Test Chat').closest('[role="button"]');
    expect(mainRow).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');

    const childRow = screen.getByTestId('ephemeral-child-row');
    const childBody = childRow.querySelector('[class~="group/child"]');
    expect(childBody).toHaveClass('border-l-transparent');
    expect(childBody).toHaveClass('bg-chatroom-bg-ephemeral');
    expect(childBody).not.toHaveClass('bg-chatroom-bg-hover');
    expect(childBody).not.toHaveClass('border-l-chatroom-accent');
    expect(mainRow).not.toHaveClass('bg-chatroom-bg-ephemeral');
  });

  it('highlights a clicked row at once until the active chatroom prop changes', () => {
    const chatrooms = [
      makeChatroom({ _id: 'chr-1', name: 'First Chat' }),
      makeChatroom({ _id: 'chr-2', name: 'Second Chat' }),
    ];
    const { rerenderWithActive } = renderSidebar(chatrooms, 'chr-1');

    const firstRow = screen.getByText('First Chat').closest('[role="button"]');
    const secondRow = screen.getByText('Second Chat').closest('[role="button"]');
    expect(firstRow).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');
    expect(secondRow).toHaveClass('border-l-transparent');

    // A repeat click on the pending row does not push the same route twice.
    fireEvent.click(secondRow!);
    fireEvent.click(secondRow!);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=chr-2');
    expect(secondRow).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');
    expect(firstRow).toHaveClass('border-l-transparent');
    expect(firstRow).not.toHaveClass('bg-chatroom-bg-hover');

    // The route commits the new active id: the clicked row stays active.
    rerenderWithActive('chr-2');

    expect(screen.getByText('Second Chat').closest('[role="button"]')).toHaveClass(
      'bg-chatroom-bg-hover',
      'border-l-chatroom-accent'
    );
    expect(screen.getByText('First Chat').closest('[role="button"]')).toHaveClass(
      'border-l-transparent'
    );
  });

  it('drops the pending highlight when the route commits a different active chatroom', () => {
    const chatrooms = [
      makeChatroom({ _id: 'chr-1', name: 'First Chat' }),
      makeChatroom({ _id: 'chr-2', name: 'Second Chat' }),
      makeChatroom({ _id: 'chr-3', name: 'Third Chat' }),
    ];
    const { rerenderWithActive } = renderSidebar(chatrooms, 'chr-1');

    fireEvent.click(screen.getByText('Second Chat').closest('[role="button"]')!);

    rerenderWithActive('chr-3');

    expect(screen.getByText('Third Chat').closest('[role="button"]')).toHaveClass(
      'bg-chatroom-bg-hover',
      'border-l-chatroom-accent'
    );
    expect(screen.getByText('Second Chat').closest('[role="button"]')).toHaveClass(
      'border-l-transparent'
    );
  });

  it('does not resurrect the pending highlight after back navigation to the source chatroom', () => {
    const chatrooms = [
      makeChatroom({ _id: 'chr-1', name: 'First Chat' }),
      makeChatroom({ _id: 'chr-2', name: 'Second Chat' }),
      makeChatroom({ _id: 'chr-3', name: 'Third Chat' }),
    ];
    const { rerenderWithActive } = renderSidebar(chatrooms, 'chr-1');

    fireEvent.click(screen.getByText('Second Chat').closest('[role="button"]')!);
    // The click must set the pending highlight before navigation starts.
    expect(screen.getByText('Second Chat').closest('[role="button"]')).toHaveClass(
      'bg-chatroom-bg-hover',
      'border-l-chatroom-accent'
    );

    // The route commits the clicked chatroom, then the user views another
    // chatroom, then navigates back to the click-time chatroom.
    rerenderWithActive('chr-2');
    rerenderWithActive('chr-3');
    rerenderWithActive('chr-1');

    expect(screen.getByText('First Chat').closest('[role="button"]')).toHaveClass(
      'bg-chatroom-bg-hover',
      'border-l-chatroom-accent'
    );
    const secondRow = screen.getByText('Second Chat').closest('[role="button"]');
    expect(secondRow).toHaveClass('border-l-transparent');
    expect(secondRow).not.toHaveClass('bg-chatroom-bg-hover');
  });

  it('highlights a clicked ephemeral child row at once', () => {
    mockEphemeralChildren.set('chr-1', [
      {
        chatroomId: 'child-1',
        name: 'Child room',
        type: 'ephemeral',
        phase: 'ready',
        completed: false,
        archived: false,
        hasUnread: false,
        missingParent: false,
        createdAt: 1,
      },
    ]);
    renderSidebar([makeChatroom({ _id: 'chr-1', name: 'Parent Chat' })], 'chr-1');

    const childRow = screen.getByTestId('ephemeral-child-row');
    const childBody = childRow.querySelector('[class~="group/child"]');
    expect(childBody).toHaveClass('border-l-transparent');

    fireEvent.click(screen.getByRole('button', { name: 'Child room' }));

    expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=child-1');
    expect(childBody).toHaveClass('bg-chatroom-bg-hover', 'border-l-chatroom-accent');
    expect(screen.getByText('Parent Chat').closest('[role="button"]')).toHaveClass(
      'border-l-transparent'
    );
  });

  it('renders working status with the shared blue indicator', () => {
    const chatroom = makeChatroom({ activityStatus: 'working' });
    renderSidebar([chatroom]);

    const item = screen.getByText('Test Chat').closest('[role="button"]');
    expect(item?.querySelector('.bg-chatroom-status-info')).toBeInTheDocument();
    expect(item?.querySelector('.bg-chatroom-status-success')).not.toBeInTheDocument();
  });

  it('renders stuck status with the shared red indicator and keeps the Start button', () => {
    const chatroom = makeChatroom({ activityStatus: 'stuck', remoteAgentStatus: 'none' });
    renderSidebar([chatroom]);

    const item = screen.getByText('Test Chat').closest('[role="button"]');
    expect(item?.querySelector('.bg-chatroom-status-error')).toBeInTheDocument();
    expect(item?.querySelector('.bg-chatroom-status-info')).not.toBeInTheDocument();
    expect(screen.getByTitle('Start with last configuration')).toBeInTheDocument();
  });

  it('renders a muted loading indicator before chatroom status resolves', () => {
    const chatroom = makeChatroom();
    mockStatuses.delete(chatroom._id);
    renderSidebar([chatroom]);

    const item = screen.getByText('Test Chat').closest('[role="button"]');
    expect(item?.querySelector('.bg-chatroom-text-muted')).toBeInTheDocument();
  });

  it('renders skeleton loader while chatrooms are loading', () => {
    (useChatroomListing as ReturnType<typeof vi.fn>).mockReturnValue({
      chatrooms: undefined,
      isLoading: true,
      ephemeralChildrenByParentId: new Map(),
    });
    render(<ChatroomSidebar activeChatroomId="chr-1" />);

    expect(screen.getByRole('status', { name: 'Loading chatrooms' })).toBeInTheDocument();
    expect(screen.getByText('Chatrooms')).toBeInTheDocument();
    // No real chatroom items during load
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('right-click on non-completed item shows context menu with "Mark as Complete"', async () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    expect(sidebarItem).toBeInTheDocument();

    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
      expect(screen.queryByTestId('chatroom-action-export')).not.toBeInTheDocument();
    });
  });

  it('long press on a row opens the context menu without selecting that chatroom', () => {
    vi.useFakeTimers();
    const chatroom = makeChatroom();
    renderSidebar([chatroom], 'other-chatroom');
    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    expect(sidebarItem).toBeInTheDocument();

    act(() => {
      fireEvent.touchStart(sidebarItem!, { touches: [{ clientX: 10, clientY: 10 }] });
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByText('Mark as Complete')).toBeInTheDocument();

    act(() => {
      fireEvent.touchEnd(sidebarItem!);
      fireEvent.click(sidebarItem!);
    });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows a neutral Mark as Complete item with a red CheckCircle icon in the row context menu', async () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    expect(sidebarItem).toBeInTheDocument();

    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    const item = await screen.findByRole('menuitem', { name: 'Mark as Complete' });
    expect(item).not.toHaveClass('text-chatroom-status-error');
    const icon = item.querySelector('svg');
    expect(icon).toHaveClass('lucide-circle-check-big');
    expect(icon).toHaveClass('text-chatroom-status-error');
    const renameIcon = screen.getByRole('menuitem', { name: 'Rename Chat' }).querySelector('svg');
    expect(renameIcon).not.toHaveClass('text-chatroom-status-error');
  });

  it('selecting "Mark as Complete" opens completion confirmation dialog (does not call mutation directly)', async () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');

    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
    });

    const completeMenuItem = screen.getByText('Mark as Complete');
    fireEvent.click(completeMenuItem);

    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });

    // Mutation should NOT be called on menu select — only on dialog confirm
    expect(mockCompleteChatroom).not.toHaveBeenCalled();
  });

  it('shows "Mark as Unread" in context menu for active chatrooms', async () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    expect(sidebarItem).toBeInTheDocument();

    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.getByText('Mark as Unread')).toBeInTheDocument();
    });
  });

  it('selecting "Mark as Unread" calls markAsUnread with chatroomId', async () => {
    const chatroom = makeChatroom();
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.getByText('Mark as Unread')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Mark as Unread'));

    await waitFor(() => {
      expect(mockMarkAsUnread).toHaveBeenCalledWith({
        chatroomId: chatroom._id,
      });
      expect(mockMarkAsRead).not.toHaveBeenCalled();
    });
  });

  it('shows "Mark as Read" when chatroom hasUnread is true', async () => {
    const chatroom = makeChatroom({ hasUnread: true });
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    if (sidebarItem) fireEvent.contextMenu(sidebarItem, { button: 2 });

    await waitFor(() => {
      expect(screen.getByText('Mark as Read')).toBeInTheDocument();
      expect(screen.queryByText('Mark as Unread')).not.toBeInTheDocument();
    });
  });

  it('selecting "Mark as Read" calls markAsRead with chatroomId', async () => {
    const chatroom = makeChatroom({ hasUnread: true });
    renderSidebar([chatroom]);

    const sidebarItem = screen.getByText('Test Chat').closest('[role="button"]');
    if (sidebarItem) fireEvent.contextMenu(sidebarItem, { button: 2 });

    await waitFor(() => expect(screen.getByText('Mark as Read')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Mark as Read'));

    await waitFor(() => {
      expect(mockMarkAsRead).toHaveBeenCalledWith({ chatroomId: chatroom._id });
      expect(mockMarkAsUnread).not.toHaveBeenCalled();
    });
  });

  it('completed chatroom items do NOT show context menu completion option', async () => {
    const completedChatroom = makeCompletedChatroom();
    renderSidebar([completedChatroom]);

    // Expand the completed section to reveal the completed chatroom
    const expandButton = screen.getByText(/Completed/);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(screen.getByText('Completed Chat')).toBeInTheDocument();
    });

    const sidebarItem = screen.getByText('Completed Chat').closest('[role="button"]');

    if (sidebarItem) {
      fireEvent.contextMenu(sidebarItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.queryByText('Mark as Complete')).not.toBeInTheDocument();
    });
  });

  it('groups idle chatrooms into Last Day, Last Week, Last Month, and Older sections', () => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const startOfYesterday = new Date(now);
    startOfYesterday.setDate(startOfYesterday.getDate() - 1);
    startOfYesterday.setHours(0, 0, 0, 0);

    renderSidebar([
      makeChatroom({
        _id: 'day',
        name: 'Day Chat',
        activityStatus: 'idle',
        lastActivityAt: startOfYesterday.getTime() + 60_000,
      }),
      makeChatroom({
        _id: 'week',
        name: 'Week Chat',
        activityStatus: 'idle',
        lastActivityAt: now - 2 * dayMs,
      }),
      makeChatroom({
        _id: 'month',
        name: 'Month Chat',
        activityStatus: 'idle',
        lastActivityAt: now - 10 * dayMs,
      }),
      makeChatroom({
        _id: 'older',
        name: 'Older Chat',
        activityStatus: 'idle',
        lastActivityAt: now - 40 * dayMs,
      }),
    ]);

    expect(screen.getByText('Last Day')).toBeInTheDocument();
    expect(screen.getByText('Last Week')).toBeInTheDocument();
    expect(screen.getByText('Last Month')).toBeInTheDocument();
    expect(screen.getByText('Older')).toBeInTheDocument();
    expect(screen.getByText('Day Chat')).toBeInTheDocument();
    expect(screen.getByText('Week Chat')).toBeInTheDocument();
    expect(screen.getByText('Month Chat')).toBeInTheDocument();
    expect(screen.getByText('Older Chat')).toBeInTheDocument();
    expect(screen.queryByText('Recent')).not.toBeInTheDocument();
  });

  it('completed chatroom context menu offers only the sensitive item', async () => {
    const activeChatroom = makeChatroom();
    const completedChatroom = makeCompletedChatroom();
    renderSidebar([activeChatroom, completedChatroom]);

    // Expand the completed section first
    const expandButton = screen.getByText(/Completed/);
    fireEvent.click(expandButton);

    await waitFor(() => {
      expect(screen.getByText('Completed Chat')).toBeInTheDocument();
    });

    const completedItem = screen.getByText('Completed Chat').closest('[role="button"]');
    if (completedItem) {
      fireEvent.contextMenu(completedItem, { button: 2 });
    }

    await waitFor(() => {
      expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Mark as Unread' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
    });
  });

  it('flips the completed row sensitive label when the chatroom is sensitive', async () => {
    renderSidebar([
      makeChatroom({
        _id: 'chr-2',
        activityStatus: 'completed',
        status: 'completed',
        name: 'Completed Chat',
        sensitive: true,
      }),
    ]);

    fireEvent.click(screen.getByText(/Completed/));
    await waitFor(() => expect(screen.getByText('Completed Chat')).toBeInTheDocument());

    const item = screen.getByText('Completed Chat').closest('[role="button"]');
    fireEvent.contextMenu(item!, { button: 2 });

    const clear = await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' });
    expect(clear.querySelector('.lucide-eye')).not.toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Sensitive' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
  });

  it('shows the sensitive item on active, recent and completed rows', async () => {
    const now = Date.now();
    const rows = [
      makeChatroom({ _id: 'active-row', name: 'Active Row' }),
      makeChatroom({
        _id: 'recent-row',
        name: 'Recent Row',
        activityStatus: 'idle',
        lastActivityAt: now,
      }),
      makeChatroom({
        _id: 'completed-row',
        name: 'Completed Row',
        activityStatus: 'completed',
        status: 'completed',
      }),
    ];
    renderSidebar(rows);

    fireEvent.click(screen.getByText(/Completed/));
    await waitFor(() => expect(screen.getByText('Completed Row')).toBeInTheDocument());

    for (const name of ['Active Row', 'Recent Row', 'Completed Row']) {
      const item = screen.getByText(name).closest('[role="button"]');
      fireEvent.contextMenu(item!, { button: 2 });
      expect(
        await screen.findByRole('menuitem', { name: 'Mark as Sensitive' })
      ).toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mark as Sensitive' }), {
        key: 'Escape',
      });
      await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    }
  });

  it('labels the sensitive item from chatroom.sensitive with the target state icon', async () => {
    renderSidebar([makeChatroom({ sensitive: false })]);
    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    const mark = await screen.findByRole('menuitem', { name: 'Mark as Sensitive' });
    expect(mark.querySelector('.lucide-eye-off')).not.toBeNull();
    expect(mark.querySelector('svg')).toHaveAttribute('width', '14');
    expect(screen.queryByRole('menuitem', { name: 'Clear Sensitive Mark' })).toBeNull();

    cleanup();
    renderSidebar([makeChatroom({ sensitive: true })]);
    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    const clear = await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' });
    expect(clear.querySelector('.lucide-eye')).not.toBeNull();
    expect(clear.querySelector('svg')).toHaveAttribute('width', '14');
    expect(screen.queryByRole('menuitem', { name: 'Mark as Sensitive' })).toBeNull();
  });

  it('calls setSensitive with the flipped value and does not change the stored value itself', async () => {
    const chatroom = makeChatroom({ sensitive: false });
    renderSidebar([chatroom]);

    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() =>
      expect(mockSetSensitive).toHaveBeenCalledWith({
        chatroomId: chatroom._id,
        sensitive: true,
      })
    );
    // The label flips only after the query pushes the new row.
    expect(chatroom.sensitive).toBe(false);
    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    expect(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
  });

  it('clears a sensitive chatroom with the flipped value', async () => {
    const chatroom = makeChatroom({ sensitive: true });
    renderSidebar([chatroom]);

    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' }));

    await waitFor(() =>
      expect(mockSetSensitive).toHaveBeenCalledWith({
        chatroomId: chatroom._id,
        sensitive: false,
      })
    );
  });

  it('keeps the old value and reports a failed sensitive write inline', async () => {
    mockSetSensitive.mockRejectedValueOnce(new Error('offline'));
    const chatroom = makeChatroom({ sensitive: false });
    renderSidebar([chatroom]);

    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() => {
      const feedback = screen.getByTestId('sidebar-feedback');
      expect(feedback).toHaveAttribute('role', 'alert');
      expect(feedback).toHaveTextContent('Could not update the sensitive mark. Try again.');
    });
    expect(chatroom.sensitive).toBe(false);
    fireEvent.contextMenu(screen.getByText('Test Chat').closest('[role="button"]')!, { button: 2 });
    expect(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
  });

  describe('right-click rename', () => {
    async function openRenameEditor(name = 'Test Chat') {
      const trigger = screen.getByText(name).closest('[role="button"]')!;
      fireEvent.contextMenu(trigger, { button: 2 });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename Chat' }));
      return { trigger, input: screen.getByLabelText('Chatroom name') as HTMLInputElement };
    }

    it('menu shows rename first', async () => {
      renderSidebar([makeChatroom()]);
      const trigger = screen.getByText('Test Chat').closest('[role="button"]')!;
      fireEvent.contextMenu(trigger, { button: 2 });
      const item = await screen.findByRole('menuitem', { name: 'Rename Chat' });
      expect(item).toBeInTheDocument();
      expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Rename Chat');
      expect(item.querySelector('svg')).toHaveAttribute('width', '14');
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockRename).not.toHaveBeenCalled();
    });

    it('menu opens the editor focused with the current name selected', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      expect(input).toHaveValue('Test Chat');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe('Test Chat'.length);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('enter saves the trimmed name', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: '  New Name  ' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() =>
        expect(mockRename).toHaveBeenCalledWith({ chatroomId: 'chr-1', name: 'New Name' })
      );
      expect(mockRename).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByLabelText('Chatroom name')).toBeNull());
    });

    it('save button saves', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Saved Name' } });
      fireEvent.click(screen.getByTitle('Save name'));
      await waitFor(() =>
        expect(mockRename).toHaveBeenCalledWith({ chatroomId: 'chr-1', name: 'Saved Name' })
      );
      await waitFor(() => expect(screen.queryByLabelText('Chatroom name')).toBeNull());
    });

    it('escape cancels and returns focus to the row', async () => {
      renderSidebar([makeChatroom()]);
      const { trigger, input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Changed' } });
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(screen.getByText('Test Chat')).toBeInTheDocument();
      expect(mockRename).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    });

    it('cancel button cancels and returns focus to the row', async () => {
      renderSidebar([makeChatroom()]);
      const { trigger, input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Changed' } });
      fireEvent.click(screen.getByTitle('Cancel'));
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(mockRename).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    });

    it('empty name cancels silently', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: '   ' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(mockRename).not.toHaveBeenCalled();
      expect(screen.queryByText('Could not rename the chatroom. Try again.')).toBeNull();
    });

    it('unchanged name is a no-op', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(mockRename).not.toHaveBeenCalled();
      expect(screen.queryByText('Could not rename the chatroom. Try again.')).toBeNull();
    });

    it('overlong name never saves and shows the error', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      expect(input).toHaveAttribute('maxlength', '100');
      fireEvent.change(input, { target: { value: 'x'.repeat(101) } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(mockRename).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Chatroom name')).toBeInTheDocument();
      expect(screen.getByText('Could not rename the chatroom. Try again.')).toBeInTheDocument();
    });

    it('failed rename keeps the editor and retries on enter', async () => {
      mockRename.mockRejectedValueOnce(new Error('boom'));
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Retry Name' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => {
        const feedback = screen.getByTestId('sidebar-feedback');
        expect(feedback).toHaveAttribute('role', 'alert');
        expect(feedback).toHaveTextContent('Could not rename the chatroom. Try again.');
      });
      expect(screen.getByLabelText('Chatroom name')).toHaveValue('Retry Name');
      fireEvent.keyDown(screen.getByLabelText('Chatroom name'), { key: 'Enter' });
      await waitFor(() => expect(mockRename).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByLabelText('Chatroom name')).toBeNull());
    });

    it('pending disables the editor and makes exactly one call', async () => {
      let resolveRename!: (value: { success: boolean; name: string }) => void;
      mockRename.mockImplementationOnce(
        () =>
          new Promise<{ success: boolean; name: string }>((resolve) => {
            resolveRename = resolve;
          })
      );
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.change(input, { target: { value: 'Pending Name' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(input).toBeDisabled());
      expect(screen.getByTitle('Save name')).toBeDisabled();
      expect(screen.getByTitle('Cancel')).toBeDisabled();
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.click(screen.getByTitle('Save name'));
      expect(mockRename).toHaveBeenCalledTimes(1);
      await act(async () => {
        resolveRename({ success: true, name: 'Pending Name' });
      });
      await waitFor(() => expect(screen.queryByLabelText('Chatroom name')).toBeNull());
    });

    it('completed row renames with no completion item', async () => {
      renderSidebar([makeChatroom(), makeCompletedChatroom()]);
      fireEvent.click(screen.getByText(/Completed/));
      await waitFor(() => expect(screen.getByText('Completed Chat')).toBeInTheDocument());
      const trigger = screen.getByText('Completed Chat').closest('[role="button"]')!;
      fireEvent.contextMenu(trigger, { button: 2 });
      expect(await screen.findByRole('menuitem', { name: 'Rename Chat' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename Chat' }));
      const input = screen.getByLabelText('Chatroom name');
      fireEvent.change(input, { target: { value: 'Renamed Completed' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() =>
        expect(mockRename).toHaveBeenCalledWith({
          chatroomId: 'chr-2',
          name: 'Renamed Completed',
        })
      );
    });

    it('outside pointerdown cancels, then selection proceeds', async () => {
      renderSidebar([makeChatroom(), makeChatroom({ _id: 'chr-2', name: 'Second Chat' })]);
      await openRenameEditor();
      const secondTrigger = screen.getByText('Second Chat').closest('[role="button"]')!;
      fireEvent.pointerDown(secondTrigger);
      expect(screen.queryByLabelText('Chatroom name')).toBeNull();
      expect(mockRename).not.toHaveBeenCalled();
      fireEvent.click(secondTrigger);
      expect(mockPush).toHaveBeenCalledWith('/app/chatroom?id=chr-2');
    });

    it('input clicks never select', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.click(input);
      expect(mockPush).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Chatroom name')).toBeInTheDocument();
    });

    it('pasted path collapses to a basename', async () => {
      renderSidebar([makeChatroom()]);
      const { input } = await openRenameEditor();
      fireEvent.paste(input, {
        clipboardData: { getData: () => '/Users/tester/my-project' },
      });
      expect(input).toHaveValue('my-project');
    });
  });

  it('play button starts agents from their saved configuration', async () => {
    const chatroom = makeChatroom({ remoteAgentStatus: 'stopped' });
    renderSidebar([chatroom]);

    const playButton = screen.getByTitle('Start with last configuration');
    fireEvent.click(playButton);

    await waitFor(() => {
      expect(mockRequestChatroomStart).toHaveBeenCalledWith({
        chatroomId: 'chr-1',
        operation: 'start',
      });
    });
    await act(async () => {});
    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
    expect(screen.queryByTestId('start-favourites-dialog')).not.toBeInTheDocument();
    expect(mockApplyFavorites).not.toHaveBeenCalled();
  });

  it('reports a neutral message when no saved agent configuration exists', async () => {
    mockRequestChatroomStart.mockResolvedValueOnce({ requested: [], skipped: [], failed: [] });
    renderSidebar([makeChatroom({ remoteAgentStatus: 'stopped' })]);

    fireEvent.click(screen.getByTitle('Start with last configuration'));

    const box = await screen.findByTestId('sidebar-feedback');
    expect(box).toHaveAttribute('role', 'alert');
    expect(box).toHaveTextContent('No saved agent configuration is available.');
  });

  it('shows a partial start failure under the row with one item per failed agent', async () => {
    mockRequestChatroomStart.mockResolvedValueOnce({
      requested: [{ role: 'planner' }],
      skipped: [],
      failed: [{ role: 'builder', error: 'Machine offline' }],
    });
    renderSidebar([makeChatroom({ remoteAgentStatus: 'stopped' })]);

    fireEvent.click(screen.getByTitle('Start with last configuration'));

    const box = await screen.findByTestId('sidebar-feedback');
    expect(box).toHaveAttribute('role', 'alert');
    expect(within(box).getByText('Failed to start 1 agent(s)')).toBeInTheDocument();
    expect(within(box).getByText('Start requested for 1 agent(s)')).toBeInTheDocument();
    expect(within(box).getByText('builder: Machine offline')).toBeInTheDocument();
  });

  it('keeps the box when the row is clicked, and Dismiss removes it', async () => {
    mockRequestChatroomStart.mockResolvedValueOnce({
      requested: [],
      skipped: [],
      failed: [{ role: 'builder', error: 'Machine offline' }],
    });
    renderSidebar([makeChatroom({ remoteAgentStatus: 'stopped' })]);
    fireEvent.click(screen.getByTitle('Start with last configuration'));
    await screen.findByTestId('sidebar-feedback');

    fireEvent.click(screen.getByRole('button', { name: /test chat/i }));
    expect(screen.getByTestId('sidebar-feedback')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
  });

  it('clears the previous box when the next start is attempted', async () => {
    mockRequestChatroomStart.mockResolvedValueOnce({
      requested: [],
      skipped: [],
      failed: [{ role: 'builder', error: 'Machine offline' }],
    });
    renderSidebar([makeChatroom({ remoteAgentStatus: 'stopped' })]);
    fireEvent.click(screen.getByTitle('Start with last configuration'));
    await screen.findByTestId('sidebar-feedback');

    fireEvent.click(screen.getByTitle('Start with last configuration'));
    await act(async () => {});
    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
  });

  it('keeps restart available for a running chatroom', async () => {
    renderSidebar([makeChatroom({ remoteAgentStatus: 'running' })]);

    fireEvent.click(screen.getByTitle('Restart agents'));

    await waitFor(() => {
      expect(mockRequestChatroomRestart).toHaveBeenCalledWith({
        chatroomId: 'chr-1',
        operation: 'restart',
      });
    });
  });

  it('shows the play button when the chatroom uses the active team structure', async () => {
    const { teamId: _legacyTeamId, ...chatroomWithoutLegacyTeamId } = makeChatroom({
      remoteAgentStatus: 'stopped',
    });
    renderSidebar([chatroomWithoutLegacyTeamId]);

    const playButton = screen.getByTitle('Start with last configuration');
    fireEvent.click(playButton);

    await waitFor(() => {
      expect(mockRequestChatroomStart).toHaveBeenCalledWith({
        chatroomId: 'chr-1',
        operation: 'start',
      });
    });
    await act(async () => {});
    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
  });

  it('shows stop for a projected active chatroom even when the daemon summary is stopped', () => {
    renderSidebar([
      makeChatroom({
        activityStatus: 'active',
        remoteAgentStatus: 'stopped',
      }),
    ]);

    expect(screen.getByTitle('Stop agents and command runs')).toBeInTheDocument();
  });

  it('stops agents and command processes from one click', async () => {
    const chatroom = makeChatroom({
      remoteAgentStatus: 'running',
    });
    renderSidebar([chatroom]);

    fireEvent.click(screen.getByTitle('Stop agents and command runs'));

    await waitFor(() => {
      expect(mockRequestChatroomStop).toHaveBeenCalledWith({
        chatroomId: chatroom._id,
        operation: 'stop',
      });
      expect(mockStopAllCommandRuns).toHaveBeenCalledWith({
        chatroomId: chatroom._id,
      });
    });
  });

  it('a fully successful stop renders no sidebar feedback', async () => {
    renderSidebar([makeChatroom({ remoteAgentStatus: 'running' })]);

    fireEvent.click(screen.getByTitle('Stop agents and command runs'));
    await act(async () => {});

    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
  });

  it('a fully successful restart renders no sidebar feedback', async () => {
    renderSidebar([makeChatroom({ remoteAgentStatus: 'running' })]);

    fireEvent.click(screen.getByTitle('Restart agents'));
    await act(async () => {});

    expect(screen.queryByTestId('sidebar-feedback')).not.toBeInTheDocument();
  });

  it('a partial restart lists its failed agents under the row', async () => {
    mockRequestChatroomRestart.mockResolvedValueOnce({
      requested: [{ role: 'planner' }],
      skipped: [],
      failed: [{ role: 'builder', error: 'Machine offline' }],
    });
    renderSidebar([makeChatroom({ remoteAgentStatus: 'running' })]);

    fireEvent.click(screen.getByTitle('Restart agents'));

    const box = await screen.findByTestId('sidebar-feedback');
    expect(box).toHaveAttribute('role', 'alert');
    expect(within(box).getByText('Failed to restart 1 agent(s)')).toBeInTheDocument();
    expect(within(box).getByText('builder: Machine offline')).toBeInTheDocument();
  });
});

describe('ChatroomSidebar main row branch', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders the branch under the name inside the row button and hides it from assistive technology', () => {
    renderSidebar([makeChatroom({ branch: 'feat/invoices' })]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;

    const branch = within(row).getByTestId('chatroom-sidebar-item-branch');
    expect(branch).toHaveTextContent('feat/invoices');
    expect(branch).toHaveClass('min-w-0', 'flex-1', 'truncate');

    const line = branch.parentElement!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    const stack = line.parentElement!;
    expect(stack).toHaveClass('flex', 'min-w-0', 'flex-1', 'flex-col');
    expect(stack.firstElementChild).toHaveTextContent('Test Chat');
    expect(stack.lastElementChild).toBe(line);
  });

  it('shows the resting branch label with its previous clause and keeps the row accessible name', () => {
    renderSidebar([
      makeChatroom({ branch: 'main', rememberedBranch: 'feat/invoices', defaultBranch: 'main' }),
    ]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;
    const label = within(row).getByTestId('chatroom-sidebar-item-branch');
    expect(label).toHaveTextContent('main (previously: feat/invoices)');
    expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
    expect(label).not.toHaveAttribute('tabindex');
    expect(label.parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps the star, unread dot and agent button on a row with a branch', () => {
    renderSidebar([makeChatroom({ branch: 'feat/invoices', isFavorite: true, hasUnread: true })]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;

    expect(within(row).queryByTestId('chatroom-sidebar-item-branch')).not.toBeNull();
    expect(row.querySelector('svg.lucide-star')).not.toBeNull();
    expect(within(row).getByLabelText('Start agents')).toBeInTheDocument();

    const nameRow = within(row).getByTestId('chatroom-sidebar-item-branch').parentElement!
      .parentElement!.firstElementChild!;
    expect(nameRow.querySelector('.bg-chatroom-accent')).not.toBeNull();
    expect(nameRow).toHaveTextContent('Test Chat');
  });

  it('renders no branch line for an absent or blank branch', () => {
    renderSidebar([makeChatroom()]);
    expect(screen.queryByTestId('chatroom-sidebar-item-branch')).toBeNull();
    expect(document.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('renders no branch line for a blank branch', () => {
    renderSidebar([makeChatroom({ branch: '   ' })]);
    expect(screen.queryByTestId('chatroom-sidebar-item-branch')).toBeNull();
    expect(document.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('masks a sensitive room and keeps the raw branch out of the row HTML', () => {
    renderSidebar([makeChatroom({ branch: 'feat/invoices', sensitive: true })]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;

    expect(within(row).getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(
      MASKED_BRANCH
    );
    expect(row.innerHTML).not.toContain('feat/invoices');
    expect(row.querySelector('svg.lucide-git-branch')).not.toBeNull();
  });

  it('renders detached HEAD for a raw HEAD branch', () => {
    renderSidebar([makeChatroom({ branch: 'HEAD' })]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;

    expect(within(row).getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(
      'detached HEAD'
    );
  });

  it('keeps a 90-character branch in the truncate span', () => {
    const long = `feat/${'a'.repeat(85)}`;
    renderSidebar([makeChatroom({ branch: long })]);
    const row = screen.getByText('Test Chat').closest('[role="button"]') as HTMLElement;

    const branch = within(row).getByTestId('chatroom-sidebar-item-branch');
    expect(branch).toHaveTextContent(long);
    expect(branch).toHaveClass('truncate');
  });

  it('shows the branch in the Active, recency, and Completed sections', async () => {
    renderSidebar([
      makeChatroom({ _id: 'active-row', name: 'Active Row', branch: 'feat/active' }),
      makeChatroom({
        _id: 'recent-row',
        name: 'Recent Row',
        activityStatus: 'idle',
        lastActivityAt: Date.now(),
        branch: 'feat/recent',
      }),
      makeChatroom({
        _id: 'completed-row',
        name: 'Completed Row',
        activityStatus: 'completed',
        status: 'completed',
        branch: 'feat/done',
      }),
    ]);

    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Last Day')).toBeInTheDocument();
    const activeRow = screen.getByText('Active Row').closest('[role="button"]') as HTMLElement;
    const recentRow = screen.getByText('Recent Row').closest('[role="button"]') as HTMLElement;
    expect(within(activeRow).getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(
      'feat/active'
    );
    expect(within(recentRow).getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(
      'feat/recent'
    );

    fireEvent.click(screen.getByText(/Completed/));
    await waitFor(() => expect(screen.getByText('Completed Row')).toBeInTheDocument());
    const completedRow = screen
      .getByText('Completed Row')
      .closest('[role="button"]') as HTMLElement;
    expect(within(completedRow).getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(
      'feat/done'
    );
  });
});

describe('ChatroomSidebar import entry point', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('has no import trigger in the header', () => {
    vi.mocked(useChatroomListing).mockReturnValue({
      chatrooms: [makeChatroom()],
      isLoading: false,
      ephemeralChildrenByParentId: new Map(),
    } as any);
    render(<ChatroomSidebar />);
    expect(screen.queryByTestId('import-open-sidebar')).toBeNull();
  });

  it('mounts the interrupted import notice above the list for a stale record', async () => {
    writeInflightImport('room-1', Date.now() - 60_000);

    vi.mocked(useChatroomListing).mockReturnValue({
      chatrooms: [makeChatroom()],
      isLoading: false,
      ephemeralChildrenByParentId: new Map(),
    } as any);
    render(<ChatroomSidebar />);

    expect(await screen.findByTestId('interrupted-import-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('import-open-sidebar')).toBeNull();
  });
});
