import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentControlDataProvider } from './AgentControlDataContext';
import { InlineAgentCard } from './InlineAgentCard';

vi.mock('../../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({ workspaces: [], isLoading: false, removeWorkspace: vi.fn() }),
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: 'jd7testchatroom0000000000000001',
    workspaces: [],
    activeWorkspace: null,
    isLoading: false,
    setPrimaryWorkspace: vi.fn(),
    removeWorkspace: vi.fn(),
  }),
}));

const queryState = vi.hoisted(() => ({ status: null as unknown }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn(),
  useSessionQuery: (query: unknown) => {
    if (query === 'agentWorkspaces:getAgentStatusForWorkspaceRole') return queryState.status;
    return null;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agentWorkspaces: {
      getAgentConfigForWorkspaceRole: 'agentWorkspaces:getAgentConfigForWorkspaceRole',
      getAgentStatusForWorkspaceRole: 'agentWorkspaces:getAgentStatusForWorkspaceRole',
    },
    agents: {
      getLastSentLaunchRequest: 'agents:getLastSentLaunchRequest',
      getStatus: 'agents:getStatus',
    },
    machines: { getAgentRestartSummaryByRole: 'skip' },
  },
}));

vi.mock('../AgentControls', () => ({
  useAgentControls: () => ({
    selectedHarness: null,
    selectedModel: null,
    selectedMachineId: null,
    selectedWorkingDir: null,
    isStarting: false,
    isStopping: false,
    handleStart: vi.fn(),
    handleStop: vi.fn(),
    setSelectedHarness: vi.fn(),
    setSelectedModel: vi.fn(),
    setSelectedMachineId: vi.fn(),
    setSelectedWorkingDir: vi.fn(),
  }),
  RemoteTabContent: () => <div data-testid="remote-tab">Remote</div>,
  CustomTabContent: () => null,
}));

vi.mock('./AgentControlsSection', () => ({
  AgentControlsSection: () => <div data-testid="controls-section" />,
}));

const baseProps = {
  role: 'builder',
  allRoles: ['builder'],
  online: true,
  lastSeenAt: Date.now() - 120_000,
  statusLabel: 'WORKING',
  statusVariant: 'working' as const,
  prompt: '',
  chatroomId: 'jd7testchatroom0000000000000001',
  restartSummary: null,
};

function makeWorkspaceStatus(errorMessage?: string, code = 'gateway_error') {
  return {
    role: 'builder',
    status: errorMessage ? 'error' : 'offline',
    isRunning: false,
    lastSeenAt: Date.now() - 120_000,
    lastSeenAction: null,
    activeWork: null,
    error: errorMessage
      ? {
          source: 'runtime',
          code,
          message: errorMessage,
          occurredAt: Date.now(),
        }
      : null,
    projectedAt: Date.now(),
    workingDir: '/tmp/workspace',
  };
}

function renderCard() {
  return render(
    <AgentControlDataProvider
      value={{
        machines: [],
        daemonConnectivity: new Map(),
        isLoadingMachines: false,
        agentConfigs: [],
        sendCommand: vi.fn(),
      }}
    >
      <InlineAgentCard {...baseProps} workspaceId="ws-status" />
    </AgentControlDataProvider>
  );
}

beforeEach(() => {
  queryState.status = null;
});

describe('InlineAgentCard header layout', () => {
  it('renders status and last seen in header', () => {
    renderCard();
    expect(screen.getByText('builder')).toBeTruthy();
    expect(screen.getByText(/ago/)).toBeTruthy();
  });

  it('does not render duplicate model line below controls', () => {
    renderCard();
    expect(screen.queryByText('big-pickle')).toBeNull();
  });
});

describe('InlineAgentCard status error alert', () => {
  it('shows the gateway-unavailable daemon error alert and keeps OFFLINE (ERROR)', () => {
    const message =
      'AI Gateway is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Start the AI Gateway in the daemon and try again.';
    queryState.status = makeWorkspaceStatus(message);
    renderCard();

    const alert = screen.getByTestId('agent-status-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert.querySelector('span')).toHaveClass('line-clamp-5', 'xl:line-clamp-4');
    expect(screen.getByText('OFFLINE (ERROR)')).toBeTruthy();
  });

  it('does not render the gateway alert for a non-gateway workspace error', () => {
    queryState.status = makeWorkspaceStatus('opencode-go request failed: 429 rate limited');
    renderCard();

    expect(screen.queryByTestId('agent-status-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('OFFLINE (ERROR)')).toBeTruthy();
  });

  it('renders no alert for a whitespace-only error message', () => {
    queryState.status = makeWorkspaceStatus('   ');
    renderCard();

    expect(screen.queryByTestId('agent-status-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the disabled gateway daemon error in the alert', () => {
    const message =
      'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.';
    queryState.status = makeWorkspaceStatus(message);
    renderCard();

    const alert = screen.getByTestId('agent-status-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.getByText('OFFLINE (ERROR)')).toBeTruthy();
  });

  it('shows the gateway_unconfigured_model error text and clears when the error clears', () => {
    const message =
      'AI Gateway model deepseek-v4.1-flash has no enabled connection. Add a connection in the AI Gateway app to route this model.';
    queryState.status = makeWorkspaceStatus(message);
    const { rerender } = renderCard();

    expect(screen.getByTestId('agent-status-error')).toHaveTextContent(message);
    expect(screen.getByText('OFFLINE (ERROR)')).toBeTruthy();

    queryState.status = makeWorkspaceStatus();
    rerender(
      <AgentControlDataProvider
        value={{
          machines: [],
          daemonConnectivity: new Map(),
          isLoadingMachines: false,
          agentConfigs: [],
          sendCommand: vi.fn(),
        }}
      >
        <InlineAgentCard {...baseProps} workspaceId="ws-status" />
      </AgentControlDataProvider>
    );
    expect(screen.queryByTestId('agent-status-error')).toBeNull();
  });

  it('renders no alert when workspaceStatus has no error', () => {
    queryState.status = makeWorkspaceStatus();
    renderCard();
    expect(screen.queryByTestId('agent-status-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the direct-harness-only refusal alert and keeps OFFLINE (ERROR)', () => {
    const refusal =
      'DeepSeek (SDK) is available for direct-harness sessions only. Main-room agents are not supported.';
    queryState.status = makeWorkspaceStatus(
      `Agent start failed: Failed to spawn agent: ${refusal}`,
      'agent.startFailed'
    );
    renderCard();

    const alert = screen.getByTestId('agent-status-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert).toHaveTextContent(refusal);
    expect(alert.querySelector('span')).toHaveClass('line-clamp-5', 'xl:line-clamp-4');
    expect(screen.getByText('OFFLINE (ERROR)')).toBeTruthy();
  });
});
