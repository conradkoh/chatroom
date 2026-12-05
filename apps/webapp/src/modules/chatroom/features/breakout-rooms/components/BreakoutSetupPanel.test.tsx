import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  BREAKOUT_PROVISIONING_STALL_MS,
  BREAKOUT_SUPPORTED_HARNESSES,
} from '@workspace/backend/src/domain/entities/breakout-room';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BreakoutSetupPanel } from './BreakoutSetupPanel';
import type { BreakoutRoomContext, BreakoutAvailability } from '../lib/breakoutCopy';

const mocks = vi.hoisted(() => ({
  availability: undefined as BreakoutAvailability | undefined,
  restartRoom: vi.fn(),
}));

vi.mock('../hooks/useBreakoutRooms', () => ({
  useBreakoutAvailability: () => mocks.availability,
}));
vi.mock('../hooks/useBreakoutRoomActions', () => ({
  useBreakoutRoomActions: () => ({ restartRoom: mocks.restartRoom }),
}));
vi.mock('../../../components/MachineCapabilitiesRefreshButton', () => ({
  MachineCapabilitiesRefreshButton: () => <button type="button">Refresh machine</button>,
}));

function context(overrides: Partial<BreakoutRoomContext> = {}): BreakoutRoomContext {
  return {
    chatroomId: 'room-1' as never,
    parentChatroomId: 'parent-1' as never,
    parentName: 'Parent',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    lifecycle: 'provisioning',
    lifecycleUpdatedAt: Date.now(),
    displayStatus: 'starting',
    isReadOnly: false,
    canSend: true,
    supportedHarnesses: BREAKOUT_SUPPORTED_HARNESSES,
    ...overrides,
  };
}

function availability(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
  return {
    parentChatroomId: 'parent-1' as never,
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    dockerState: 'ready',
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentials: { anthropic: { configured: true }, opencode: { configured: false } },
    credentialCommands: {
      anthropic: 'chatroom machine breakout-credential set',
      opencode: 'chatroom machine breakout-credential set --provider opencode',
    },
    ...overrides,
  };
}

function renderPanel(overrides: Partial<BreakoutRoomContext> = {}, onOpenParent = vi.fn()) {
  render(<BreakoutSetupPanel context={context(overrides)} onOpenParent={onOpenParent} />);
  return onOpenParent;
}

describe('BreakoutSetupPanel', () => {
  beforeEach(() => {
    mocks.availability = availability();
    mocks.restartRoom.mockReset().mockResolvedValue(undefined);
  });

  it('shows setup stage, elapsed time and send hint while starting', () => {
    renderPanel({ provisioningStep: 'seeding', lifecycleUpdatedAt: Date.now() - 12_000 });
    expect(screen.getByTestId('breakout-setup-panel')).toHaveAttribute('data-state', 'starting');
    expect(screen.getByText('Setup in progress')).toBeInTheDocument();
    expect(screen.getAllByText('Copying workspace…').length).toBeGreaterThan(0);
    expect(screen.getByTestId('breakout-setup-elapsed')).toHaveTextContent('In this stage for');
    expect(
      screen.getByText('You can read and send messages while setup finishes.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart room' })).toBeNull();
    expect(screen.queryByText('Refresh capabilities')).toBeNull();
  });

  it('shows the pending stage and elapsed time', () => {
    renderPanel();
    expect(screen.getAllByText('Starting…').length).toBeGreaterThan(0);
    expect(screen.getByTestId('breakout-setup-elapsed')).toBeInTheDocument();
  });

  it('shows a stepped stall and enabled restart', () => {
    renderPanel({
      lifecycleUpdatedAt: Date.now() - BREAKOUT_PROVISIONING_STALL_MS.seeding - 1,
      provisioningStep: 'seeding',
    });
    expect(screen.getByTestId('breakout-setup-panel')).toHaveAttribute('data-state', 'stalled');
    expect(screen.getByText('Setup stalled')).toBeInTheDocument();
    expect(screen.getByTestId('breakout-setup-stalled')).toHaveTextContent(
      'longer than this stage allows'
    );
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeEnabled();
  });

  it('names the machine and daemon for a pending stall', () => {
    renderPanel({ lifecycleUpdatedAt: Date.now() - BREAKOUT_PROVISIONING_STALL_MS.pending - 1 });
    expect(screen.getByTestId('breakout-setup-stalled')).toHaveTextContent('daemon on laptop-m2');
  });

  it('shows Docker remedy and capability refresh even when Docker is ready', () => {
    renderPanel({
      lifecycle: 'failed',
      displayStatus: 'failed',
      lifecycleError: {
        code: 'BREAKOUT_DOCKER_NOT_READY',
        message: 'Docker engine is not reachable: test',
        occurredAt: Date.now(),
      },
    });
    expect(screen.getByTestId('breakout-setup-failure')).toHaveTextContent('Docker is not ready');
    expect(screen.getByTestId('breakout-setup-failure')).toHaveTextContent(
      "Start Docker. Refresh the machine's capabilities."
    );
    expect(screen.getByTestId('breakout-setup-daemon-message')).toHaveTextContent(
      'Docker engine is not reachable: test'
    );
    expect(screen.getByText('Refresh capabilities')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeInTheDocument();
  });

  it('shows the unconfigured provider command and refresh action', () => {
    renderPanel({
      lifecycle: 'failed',
      displayStatus: 'failed',
      lifecycleError: {
        code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
        message: 'missing',
        occurredAt: 1,
      },
    });
    expect(
      screen.getByText('chatroom machine breakout-credential set --provider opencode')
    ).toBeInTheDocument();
    expect(screen.queryByText('chatroom machine breakout-credential set')).toBeNull();
    expect(screen.getByTestId('breakout-credential-command-opencode')).toBeInTheDocument();
    expect(screen.getByTitle('Copy Command')).toBeInTheDocument();
    expect(screen.getByText('Refresh capabilities')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeInTheDocument();
  });

  it('shows a command for each unconfigured provider', () => {
    mocks.availability = availability({
      credentials: { anthropic: { configured: false }, opencode: { configured: false } },
    });
    renderPanel({
      lifecycle: 'failed',
      displayStatus: 'failed',
      lifecycleError: {
        code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
        message: 'missing',
        occurredAt: 1,
      },
    });

    expect(screen.getByText('chatroom machine breakout-credential set')).toBeInTheDocument();
    expect(
      screen.getByText('chatroom machine breakout-credential set --provider opencode')
    ).toBeInTheDocument();
    expect(screen.getByTestId('breakout-credential-command-anthropic')).toBeInTheDocument();
    expect(screen.getByTestId('breakout-credential-command-opencode')).toBeInTheDocument();
  });

  it('opens the parent to free capacity', () => {
    const onOpenParent = vi.fn();
    renderPanel(
      {
        lifecycle: 'failed',
        displayStatus: 'failed',
        lifecycleError: { code: 'BREAKOUT_RUNNING_CAP_REACHED', message: 'cap', occurredAt: 1 },
      },
      onOpenParent
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open parent chatroom' }));
    expect(onOpenParent).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeInTheDocument();
  });

  it.each(['BREAKOUT_IMAGE_UNAVAILABLE', 'BREAKOUT_CONTAINER_NAME_CONFLICT'])(
    'offers restart only for %s',
    (code) => {
      renderPanel({
        lifecycle: 'failed',
        displayStatus: 'failed',
        lifecycleError: { code, message: 'failure', occurredAt: 1 },
      });
      expect(screen.queryByText('Refresh capabilities')).toBeNull();
      expect(screen.queryByText('docker rm')).toBeNull();
      expect(screen.getByRole('button', { name: 'Restart room' })).toBeInTheDocument();
    }
  );

  it('uses retry copy for unknown failure codes', () => {
    renderPanel({
      lifecycle: 'failed',
      displayStatus: 'failed',
      lifecycleError: { code: 'UNKNOWN', message: 'failure', occurredAt: 1 },
    });
    expect(screen.getByTestId('breakout-setup-failure')).toHaveTextContent(
      'The room failed to start'
    );
    expect(screen.getByTestId('breakout-setup-failure')).toHaveTextContent(
      'The room failed to start. Restart the room to try again.'
    );
  });

  it('hides actions when the machine is offline', () => {
    mocks.availability = availability({ machineOnline: false });
    renderPanel({ lifecycle: 'provisioning', displayStatus: 'machine_offline' });
    expect(screen.getByTestId('breakout-setup-panel')).toHaveAttribute(
      'data-state',
      'machine_offline'
    );
    expect(screen.getByTestId('breakout-setup-offline')).toHaveTextContent('laptop-m2 is offline');
    expect(screen.queryByRole('button', { name: 'Restart room' })).toBeNull();
    expect(screen.queryByText('Refresh capabilities')).toBeNull();
  });

  it('disables restart when the room machine differs', () => {
    mocks.availability = availability({ machineId: 'machine-2' });
    renderPanel({ lifecycle: 'failed', displayStatus: 'failed' });
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeDisabled();
    expect(screen.getByTestId('breakout-setup-restart-reason')).toHaveTextContent(
      'different machine'
    );
    expect(screen.queryByText('Refresh capabilities')).toBeNull();
  });

  it('waits for availability before restart', () => {
    mocks.availability = undefined;
    renderPanel({ lifecycle: 'failed', displayStatus: 'failed' });
    expect(screen.getByRole('button', { name: 'Restart room' })).toBeDisabled();
    expect(screen.getByTestId('breakout-setup-restart-reason')).toHaveTextContent(
      'Checking Docker and credentials…'
    );
  });

  it('keeps restart mounted while a restart is pending', async () => {
    let resolveRestart!: () => void;
    mocks.restartRoom.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRestart = resolve;
        })
    );
    renderPanel({ lifecycle: 'failed', displayStatus: 'failed' });
    fireEvent.click(screen.getByRole('button', { name: 'Restart room' }));
    expect(mocks.restartRoom).toHaveBeenCalledWith('room-1');
    expect(await screen.findByText('Restarting…')).toBeInTheDocument();
    expect(screen.getByTestId('breakout-setup-actions')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Refresh capabilities')).toBeNull();
    resolveRestart();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Restart room' })).toBeInTheDocument()
    );
  });

  it('shows a restart refusal inline', async () => {
    mocks.restartRoom.mockRejectedValue(new Error('unknown'));
    renderPanel({ lifecycle: 'failed', displayStatus: 'failed' });
    fireEvent.click(screen.getByRole('button', { name: 'Restart room' }));
    expect(await screen.findByTestId('breakout-setup-restart-error')).toHaveTextContent(
      'Could not restart this room. Try again.'
    );
  });
});
