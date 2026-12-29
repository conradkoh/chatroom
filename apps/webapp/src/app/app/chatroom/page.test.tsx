import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomPageClient } from './ChatroomPageClient';

import type * as ChatroomModule from '@/modules/chatroom';
import { ChatroomWorkspaceProvider } from '@/modules/chatroom/context/ChatroomWorkspaceContext';
import { PrivacyModeProvider, usePrivacyMode } from '@/modules/chatroom/context/PrivacyModeContext';

const mockUseSessionQuery = vi.fn();
const mockUseChatroomListing = vi.fn();
const mockObserveChatroom = vi.fn();
const mockPush = vi.fn();
const CHATROOM_ID = 'n576raxak4gfqyr503d22dmf718a9p4w' as Id<'chatroom_rooms'>;
const NEXT_CHATROOM_ID = 'm576raxak4gfqyr503d22dmf718a9p4w' as Id<'chatroom_rooms'>;
const EPHEMERAL_CHILD_ID = 'e576raxak4gfqyr503d22dmf718a9p4w' as Id<'chatroom_rooms'>;
const MESSAGE_ID = 'k17chatroommessageidfromanothertable';

type ListedIds = {
  chatroomIds?: string[];
  ephemeralChildIds?: string[];
};

function mockListing({ chatroomIds = [], ephemeralChildIds = [] }: ListedIds = {}) {
  mockUseChatroomListing.mockReturnValue({
    chatrooms: chatroomIds.map((_id) => ({ _id })),
    ephemeralChildren: ephemeralChildIds.map((chatroomId) => ({ chatroomId })),
    isLoading: false,
  });
}

type ResolveResult = FunctionReturnType<typeof api.chatrooms.resolveId>;

let mockSearchParams = new URLSearchParams(`id=${CHATROOM_ID}`);
let mockResolveResult: ResolveResult | undefined = {
  status: 'valid',
  chatroomId: CHATROOM_ID,
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@/modules/chatroom/hooks/useObserveChatroom', () => ({
  useObserveChatroom: (chatroomId: string | null | undefined) => {
    mockObserveChatroom(chatroomId);
  },
}));

vi.mock('@/modules/chatroom/context/ChatroomListingContext', () => ({
  useChatroomListing: () => mockUseChatroomListing(),
}));

vi.mock('@/modules/chatroom/context/CommandDialogContext', () => ({
  useCommandDialogActions: () => ({
    openDialog: vi.fn(),
    closeDialog: vi.fn(),
  }),
}));

vi.mock('@/modules/chatroom/components/ChatroomSidebar', () => ({
  ChatroomSidebar: () => <div data-testid="chatroom-sidebar" />,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['test-session'],
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: (query: unknown, args: unknown) => {
    mockUseSessionQuery(query, args);
    if (query === 'chatrooms:resolveId') {
      return mockResolveResult;
    }
    if (query === 'workspaces:getPrimaryWorkspaceForChatroom') {
      return {
        _id: 'r1',
        machineId: 'machine-a',
        workingDir: '/code',
        hostname: 'dev',
        registeredAt: 1,
        registeredBy: 'planner',
        fileTreeSyncEnabled: false,
      };
    }
    if (query === 'chatrooms:getTeamStructureForChatroom') {
      return {
        teamId: 'duo',
        teamName: 'Duo',
        entryPoint: 'planner',
        roles: [
          { role: 'planner', lifecycle: 'permanent', optional: false },
          { role: 'builder', lifecycle: 'permanent', optional: false },
        ],
      };
    }
    if (query === 'agents:listLastSentLaunchRequests') {
      return [];
    }
    if (query === 'agents:getStatus') {
      if (typeof args === 'object' && args !== null && 'role' in args && args.role !== 'planner') {
        return null;
      }
      return {
        role: 'planner',
        status: 'offline',
        isRunning: false,
        workingDir: '/code',
        lastSeenAt: null,
        lastSeenAction: null,
        activeWork: null,
        error: null,
        projectedAt: 1,
      };
    }
    if (query === 'agents:getLastSentLaunchRequest') {
      if (typeof args === 'object' && args !== null && 'role' in args && args.role !== 'planner') {
        return null;
      }
      return {
        role: 'planner',
        type: 'remote',
        machineId: 'machine-a',
        agentHarness: 'opencode-sdk',
        model: 'opencode/big-pickle',
        workingDir: '/code',
        requestedAt: 1,
      };
    }
    if (query === 'agentWorkspaces:getAgentConfigForWorkspaceRole') {
      if (typeof args === 'object' && args !== null && 'role' in args && args.role !== 'planner') {
        return null;
      }
      return {
        role: 'planner',
        machineId: 'machine-a',
        agentHarness: 'opencode-sdk',
        model: 'opencode/big-pickle',
        workingDir: '/code',
        requestedAt: 1,
      };
    }
    if (query === 'agentWorkspaces:getAgentStatusForWorkspaceRole') {
      if (typeof args === 'object' && args !== null && 'role' in args && args.role !== 'planner') {
        return null;
      }
      return {
        role: 'planner',
        status: 'offline',
        isRunning: false,
        workingDir: '/code',
        lastSeenAt: null,
        lastSeenAction: null,
        activeWork: null,
        error: null,
        projectedAt: 1,
      };
    }
    if (query === 'machines:listMachines') {
      return {
        machines: [
          {
            machineId: 'machine-a',
            hostname: 'host-a',
            os: 'darwin',
            availableHarnesses: ['opencode-sdk'],
            harnessVersions: {},
          },
        ],
      };
    }
    if (query === 'machineConfigFavorites:getMachineConfigFavorites' && args !== 'skip') {
      return { favorites: [] };
    }
    if (query === 'machines:getAgentRestartSummariesByRoles') {
      return [];
    }
    if (query === 'machines:getAgentRestartSummaryByRole') {
      return null;
    }
    return undefined;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getTeamStructureForChatroom: 'chatrooms:getTeamStructureForChatroom',
      resolveId: 'chatrooms:resolveId',
    },
    agents: {
      requestStop: 'agents:requestStop',
      requestStopAll: 'agents:requestStopAll',
      saveConfig: 'agents:saveConfig',
      listLastSentLaunchRequests: 'agents:listLastSentLaunchRequests',
      getStatus: 'agents:getStatus',
      getLastSentLaunchRequest: 'agents:getLastSentLaunchRequest',
    },
    agentWorkspaces: {
      getAgentConfigForWorkspaceRole: 'agentWorkspaces:getAgentConfigForWorkspaceRole',
      getAgentStatusForWorkspaceRole: 'agentWorkspaces:getAgentStatusForWorkspaceRole',
    },
    machineConfigFavorites: {
      getMachineConfigFavorites: 'machineConfigFavorites:getMachineConfigFavorites',
      setMachineConfigFavorites: 'machineConfigFavorites:setMachineConfigFavorites',
    },
    machines: {
      listMachines: 'machines:listMachines',
      getMachineModels: 'machines:getMachineModels',
      getMachineModelFilters: 'machines:getMachineModelFilters',
      upsertMachineModelFilters: 'machines:upsertMachineModelFilters',
      requestCapabilitiesRefresh: 'machines:requestCapabilitiesRefresh',
      getCapabilitiesRefreshBatch: 'machines:getCapabilitiesRefreshBatch',
      getAgentRestartSummariesByRoles: 'machines:getAgentRestartSummariesByRoles',
      getAgentRestartSummaryByRole: 'machines:getAgentRestartSummaryByRole',
    },
    workspaces: {
      getPrimaryWorkspaceForChatroom: 'workspaces:getPrimaryWorkspaceForChatroom',
      setPrimaryWorkspaceForChatroom: 'workspaces:setPrimaryWorkspaceForChatroom',
    },
  },
}));

vi.mock('convex/react', () => ({
  useQueries: () => ({}),
}));

vi.mock('@/hooks/useMachineModels', () => ({
  useMachineModels: () => ({
    availableModels: {
      'opencode-sdk': ['opencode/big-pickle'],
    },
    isLoading: false,
  }),
}));

vi.mock('@/lib/environment', () => ({
  getDaemonStartCommand: () => 'chatroom daemon',
}));

vi.mock('@/contexts/PromptsContext', () => ({
  PromptsContext: React.createContext({ getAgentPrompt: () => '' }),
}));

vi.mock('@/modules/chatroom/hooks/useAgentPanelData', () => {
  const agentPanelData = {
    agents: [
      {
        role: 'planner',
        type: 'remote',
        state: 'stopped',
        model: 'opencode/big-pickle',
        agentHarness: 'opencode-sdk',
        machineId: 'machine-a',
      },
    ],
    teamRoles: ['planner'],
    machines: [
      {
        machineId: 'machine-a',
        hostname: 'host-a',
        os: 'darwin',
        availableHarnesses: ['opencode-sdk'],
        harnessVersions: {},
      },
    ],
    machineConfigs: [
      {
        role: 'planner',
        machineId: 'machine-a',
        agentType: 'opencode-sdk',
        model: 'opencode/big-pickle',
        workingDir: '/code',
        updatedAt: Date.now(),
      },
    ],
    sendCommand: vi.fn().mockResolvedValue(undefined),
    isLoading: false,
    teamId: 'duo',
  };

  return {
    useAgentPanelData: () => agentPanelData,
    useAgentPanelDataSubscriptions: () => agentPanelData,
  };
});

vi.mock('@/modules/chatroom/hooks/useAgentStatuses', () => ({
  useAgentStatuses: () => ({
    agents: [
      {
        role: 'planner',
        online: false,
        lastSeenAt: null,
        latestEventType: null,
        statusVariant: 'offline',
      },
    ],
  }),
}));

vi.mock('@/modules/chatroom/workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({
    workspaces: [
      {
        machineId: 'machine-a',
        workingDir: '/code',
        id: 'machine-a::/code',
        hostname: 'dev',
        machineAlias: undefined,
        agentRoles: [],
        _registryId: 'r1',
      },
    ],
    isLoading: false,
    removeWorkspace: vi.fn(),
  }),
}));

vi.mock('@/components/ui/fixed-modal', () => ({
  FixedModal: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div data-testid="fixed-modal">{children}</div> : null,
  FixedModalContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  FixedModalBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalSidebar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/modules/chatroom', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ChatroomModule;
  const { AgentSettingsModal } = await import('@/modules/chatroom/components/AgentSettingsModal');
  const { usePrivacyModeActive } = await import('@/modules/chatroom/context/PrivacyModeContext');
  function PrivacyModeProbe() {
    const privacyModeActive = usePrivacyModeActive();
    return <span data-testid="privacy-mode-probe" data-active={String(privacyModeActive)} />;
  }
  return {
    ...actual,
    ChatroomDashboard: ({ chatroomId }: { chatroomId: string }) => (
      <div data-testid="chatroom-dashboard">
        <PrivacyModeProbe />
        <ChatroomWorkspaceProvider chatroomId={chatroomId as never}>
          <AgentSettingsModal
            isOpen
            onClose={() => undefined}
            chatroomId={chatroomId}
            currentTeam={{ id: 'duo', name: null, entryPoint: null, roles: ['planner'] }}
            initialTab="agents"
          />
        </ChatroomWorkspaceProvider>
      </div>
    ),
  };
});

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

function PrivacyModeToggleProbe() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return (
    <button
      type="button"
      data-testid="privacy-mode-toggle-probe"
      aria-pressed={privacyModeActive}
      onClick={togglePrivacyMode}
    >
      Toggle privacy
    </button>
  );
}

describe('Chatroom page agents settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockListing();
    mockSearchParams = new URLSearchParams(`id=${CHATROOM_ID}`);
    mockResolveResult = { status: 'valid', chatroomId: CHATROOM_ID };
  });

  it('loads workspace, agent directory, status, and config as separate queries', async () => {
    render(<ChatroomPageClient />);

    await waitFor(() => {
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'workspaces:getPrimaryWorkspaceForChatroom',
        {
          chatroomId: CHATROOM_ID,
        }
      );
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'agentWorkspaces:getAgentConfigForWorkspaceRole',
        { workspaceId: 'r1', role: 'planner' }
      );
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'agentWorkspaces:getAgentStatusForWorkspaceRole',
        { workspaceId: 'r1', role: 'planner' }
      );
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'agentWorkspaces:getAgentConfigForWorkspaceRole',
        { workspaceId: 'r1', role: 'builder' }
      );
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'agentWorkspaces:getAgentStatusForWorkspaceRole',
        { workspaceId: 'r1', role: 'builder' }
      );
    });
  });
});

describe('Chatroom page route gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockListing();
    mockSearchParams = new URLSearchParams(`id=${CHATROOM_ID}`);
    mockResolveResult = { status: 'valid', chatroomId: CHATROOM_ID };
  });

  it('opens a listed main chatroom without waiting for resolveId', () => {
    mockListing({ chatroomIds: [CHATROOM_ID] });
    mockResolveResult = undefined;

    const { rerender } = render(<ChatroomPageClient />);

    const dashboard = screen.getByTestId('chatroom-dashboard');
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(mockObserveChatroom).toHaveBeenCalledWith(CHATROOM_ID);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', { rawId: CHATROOM_ID });

    // The late resolveId answer for the open id does not remount the dashboard.
    mockResolveResult = { status: 'valid', chatroomId: CHATROOM_ID };
    rerender(<ChatroomPageClient />);
    expect(screen.getByTestId('chatroom-dashboard')).toBe(dashboard);
  });

  it('opens a listed ephemeral child without waiting for resolveId', () => {
    mockListing({ ephemeralChildIds: [EPHEMERAL_CHILD_ID] });
    mockSearchParams = new URLSearchParams(`id=${EPHEMERAL_CHILD_ID}`);
    mockResolveResult = undefined;

    render(<ChatroomPageClient />);

    expect(screen.getByTestId('chatroom-dashboard')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(mockObserveChatroom).toHaveBeenCalledWith(EPHEMERAL_CHILD_ID);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', {
      rawId: EPHEMERAL_CHILD_ID,
    });
  });

  it('shows the loading state for an unlisted id until the gate resolves', () => {
    mockResolveResult = undefined;

    render(<ChatroomPageClient />);

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(mockObserveChatroom).not.toHaveBeenCalled();
    expect(mockUseSessionQuery).toHaveBeenCalledTimes(1);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', { rawId: CHATROOM_ID });
  });

  it('shows not-found when resolveId rejects a listed chatroom', () => {
    mockListing({ chatroomIds: [CHATROOM_ID] });
    mockResolveResult = { status: 'not-found' };

    render(<ChatroomPageClient />);

    expect(screen.getByRole('heading', { name: 'Chatroom not found' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(mockObserveChatroom).not.toHaveBeenCalled();
  });

  it.each([
    ['an id from another table', MESSAGE_ID],
    ['a malformed raw id', 'not-a-convex-id'],
  ])('shows the not-found state for %s and mounts no dashboard', (_label, rawId) => {
    mockSearchParams = new URLSearchParams(`id=${rawId}`);
    mockResolveResult = { status: 'not-found' };

    render(<ChatroomPageClient />);

    expect(screen.getByRole('heading', { name: 'Chatroom not found' })).toBeInTheDocument();
    expect(
      screen.getByText('This link points to a chatroom that is not available on this deployment.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to chatrooms' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(mockObserveChatroom).not.toHaveBeenCalled();
    expect(mockUseSessionQuery).toHaveBeenCalledTimes(1);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', { rawId });
    expect(mockUseSessionQuery).not.toHaveBeenCalledWith(
      'workspaces:getPrimaryWorkspaceForChatroom',
      expect.anything()
    );
    expect(mockUseSessionQuery).not.toHaveBeenCalledWith(
      'chatrooms:getTeamStructureForChatroom',
      expect.anything()
    );
  });

  it('shows the not-found state when the URL has no id and runs no chatroom query', () => {
    mockSearchParams = new URLSearchParams();

    render(<ChatroomPageClient />);

    expect(screen.getByRole('heading', { name: 'Chatroom not found' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(mockUseSessionQuery).not.toHaveBeenCalled();
    expect(mockObserveChatroom).not.toHaveBeenCalled();
  });

  it('passes the raw string to the gate before any typed chatroom query', () => {
    mockSearchParams = new URLSearchParams(`id=${MESSAGE_ID}`);

    render(<ChatroomPageClient />);

    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', { rawId: MESSAGE_ID });
  });

  it('switches to another listed chatroom id at once and keeps the sidebar mounted', async () => {
    mockListing({ chatroomIds: [CHATROOM_ID, NEXT_CHATROOM_ID] });
    const { rerender } = render(<ChatroomPageClient />);

    const dashboard = await screen.findByTestId('chatroom-dashboard');
    const sidebar = screen.getByTestId('chatroom-sidebar');

    mockSearchParams = new URLSearchParams(`id=${NEXT_CHATROOM_ID}`);
    mockResolveResult = undefined;

    rerender(<ChatroomPageClient />);

    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chatroom-sidebar')).toBe(sidebar);
    const nextDashboard = screen.getByTestId('chatroom-dashboard');
    expect(nextDashboard).not.toBe(dashboard);
    expect(mockObserveChatroom).toHaveBeenLastCalledWith(NEXT_CHATROOM_ID);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', {
      rawId: NEXT_CHATROOM_ID,
    });

    // The late resolveId answer for the open id does not remount it.
    mockResolveResult = { status: 'valid', chatroomId: NEXT_CHATROOM_ID };
    rerender(<ChatroomPageClient />);
    expect(screen.getByTestId('chatroom-dashboard')).toBe(nextDashboard);
  });

  it('reads privacy mode off when the route renders without the /app layout provider', async () => {
    render(<ChatroomPageClient />);

    await screen.findByTestId('chatroom-dashboard');
    expect(screen.getByTestId('privacy-mode-probe')).toHaveAttribute('data-active', 'false');
  });

  it('keeps the stored privacy mode preference when the open chatroom changes', async () => {
    mockListing({ chatroomIds: [CHATROOM_ID, NEXT_CHATROOM_ID] });
    const tree = (
      <PrivacyModeProvider>
        <PrivacyModeToggleProbe />
        <ChatroomPageClient />
      </PrivacyModeProvider>
    );
    const { rerender } = render(tree);

    await screen.findByTestId('chatroom-dashboard');
    expect(screen.getByTestId('privacy-mode-probe')).toHaveAttribute('data-active', 'true');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(screen.getByTestId('privacy-mode-probe')).toHaveAttribute('data-active', 'false');
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');

    mockSearchParams = new URLSearchParams(`id=${NEXT_CHATROOM_ID}`);
    mockResolveResult = undefined;
    rerender(tree);

    expect(screen.getByTestId('privacy-mode-probe')).toHaveAttribute('data-active', 'false');
  });

  it('keeps the chatroom layout mounted while an unlisted chatroom id resolves', async () => {
    const { rerender } = render(<ChatroomPageClient />);

    const dashboard = await screen.findByTestId('chatroom-dashboard');
    const sidebar = screen.getByTestId('chatroom-sidebar');

    mockSearchParams = new URLSearchParams(`id=${NEXT_CHATROOM_ID}`);
    mockResolveResult = undefined;

    rerender(<ChatroomPageClient />);

    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chatroom-sidebar')).toBe(sidebar);
    expect(screen.getByTestId('chatroom-dashboard')).toBe(dashboard);
    expect(mockObserveChatroom).toHaveBeenLastCalledWith(CHATROOM_ID);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', {
      rawId: NEXT_CHATROOM_ID,
    });

    mockResolveResult = { status: 'valid', chatroomId: NEXT_CHATROOM_ID };

    rerender(<ChatroomPageClient />);

    const nextDashboard = await screen.findByTestId('chatroom-dashboard');
    expect(nextDashboard).not.toBe(dashboard);
    expect(screen.getByTestId('chatroom-sidebar')).toBe(sidebar);
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(mockObserveChatroom).toHaveBeenLastCalledWith(NEXT_CHATROOM_ID);
  });

  it('shows not-found and unmounts the layout when an accepted chatroom switches to an unknown id', async () => {
    const { rerender } = render(<ChatroomPageClient />);

    expect(await screen.findByTestId('chatroom-dashboard')).toBeInTheDocument();

    mockSearchParams = new URLSearchParams(`id=${MESSAGE_ID}`);
    mockResolveResult = undefined;

    rerender(<ChatroomPageClient />);

    expect(screen.getByTestId('chatroom-dashboard')).toBeInTheDocument();
    expect(mockObserveChatroom).toHaveBeenLastCalledWith(CHATROOM_ID);

    mockUseSessionQuery.mockClear();
    mockResolveResult = { status: 'not-found' };

    rerender(<ChatroomPageClient />);

    expect(screen.getByRole('heading', { name: 'Chatroom not found' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
    expect(mockObserveChatroom).not.toHaveBeenCalledWith(MESSAGE_ID);
    expect(mockUseSessionQuery).toHaveBeenCalledWith('chatrooms:resolveId', { rawId: MESSAGE_ID });
    expect(mockUseSessionQuery).not.toHaveBeenCalledWith(
      'workspaces:getPrimaryWorkspaceForChatroom',
      expect.anything()
    );
    expect(mockUseSessionQuery).not.toHaveBeenCalledWith(
      'chatrooms:getTeamStructureForChatroom',
      expect.anything()
    );
  });

  it('shows the spinner instead of remounting the old room after not-found and a new unlisted pending id', async () => {
    const { rerender } = render(<ChatroomPageClient />);

    expect(await screen.findByTestId('chatroom-dashboard')).toBeInTheDocument();

    const unknownId = MESSAGE_ID;
    mockSearchParams = new URLSearchParams(`id=${unknownId}`);
    mockResolveResult = { status: 'not-found' };

    rerender(<ChatroomPageClient />);

    expect(screen.getByRole('heading', { name: 'Chatroom not found' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();

    mockObserveChatroom.mockClear();
    mockSearchParams = new URLSearchParams(`id=${NEXT_CHATROOM_ID}`);
    mockResolveResult = undefined;

    rerender(<ChatroomPageClient />);

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-dashboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-sidebar')).not.toBeInTheDocument();
    expect(mockObserveChatroom).not.toHaveBeenCalled();
  });

  it('renders the dashboard for a valid owned chatroom', async () => {
    render(<ChatroomPageClient />);

    expect(await screen.findByTestId('chatroom-dashboard')).toBeInTheDocument();
    expect(mockObserveChatroom).toHaveBeenCalledWith(CHATROOM_ID);
    await waitFor(() => {
      expect(mockUseSessionQuery).toHaveBeenCalledWith(
        'workspaces:getPrimaryWorkspaceForChatroom',
        { chatroomId: CHATROOM_ID }
      );
    });
  });

  it('returns to the chatroom list from the not-found state', async () => {
    mockResolveResult = { status: 'not-found' };

    render(<ChatroomPageClient />);

    fireEvent.click(screen.getByRole('button', { name: 'Go to chatrooms' }));

    expect(mockPush).toHaveBeenCalledWith('/app');
  });
});
