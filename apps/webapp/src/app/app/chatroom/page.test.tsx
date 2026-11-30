import { render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomPageClient } from './ChatroomPageClient';

import type * as ChatroomModule from '@/modules/chatroom';
import { ChatroomWorkspaceProvider } from '@/modules/chatroom/context/ChatroomWorkspaceContext';

const mockUseSessionQuery = vi.fn();
const CHATROOM_ID = 'n576raxak4gfqyr503d22dmf718a9p4w';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`id=${CHATROOM_ID}`),
}));

vi.mock('@/modules/chatroom/hooks/useObserveChatroom', () => ({
  useObserveChatroom: () => undefined,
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
    if (query === 'breakoutRooms:getBreakoutRoomContext') {
      // A main room: the agent panel keeps the host machine's harness report.
      return null;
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
    breakoutRooms: {
      getBreakoutRoomContext: 'breakoutRooms:getBreakoutRoomContext',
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
  return {
    ...actual,
    ChatroomDashboard: ({ chatroomId }: { chatroomId: string }) => (
      <ChatroomWorkspaceProvider chatroomId={chatroomId as never}>
        <AgentSettingsModal
          isOpen
          onClose={() => undefined}
          chatroomId={chatroomId}
          currentTeamId="duo"
          currentTeamRoles={['planner']}
          initialTab="agents"
        />
      </ChatroomWorkspaceProvider>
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

describe('Chatroom page agents settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
