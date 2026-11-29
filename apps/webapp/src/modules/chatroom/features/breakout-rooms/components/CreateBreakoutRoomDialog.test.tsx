import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConvexError } from 'convex/values';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateBreakoutRoomDialog } from './CreateBreakoutRoomDialog';
import type { BreakoutAvailability } from '../lib/breakoutCopy';

// jsdom does not provide matchMedia (used by the team picker's responsive shell).
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// The dialog renders MachineCapabilitiesRefreshButton for Docker reasons.
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn(),
  useSessionQuery: () => undefined,
}));

const mocks = vi.hoisted(() => ({
  createRoom: vi.fn(),
  retireRoom: vi.fn(),
  restartRoom: vi.fn(),
  markSeen: vi.fn(),
}));
vi.mock('../hooks/useBreakoutRoomActions', () => ({ useBreakoutRoomActions: () => mocks }));

function availability(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
  return {
    parentChatroomId: 'parent-1' as never,
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    dockerState: 'ready',
    claudeCredentialConfigured: true,
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentialCommand: 'chatroom machine breakout-credential set',
    ...overrides,
  };
}

function renderDialog(
  options: {
    availability?: BreakoutAvailability | undefined;
    onOpenChange?: (open: boolean) => void;
    onCreated?: (chatroomId: string) => void;
  } = {}
) {
  const onOpenChange = options.onOpenChange ?? vi.fn();
  const onCreated = options.onCreated ?? vi.fn();
  const result = render(
    <CreateBreakoutRoomDialog
      open
      onOpenChange={onOpenChange}
      parentChatroomId={'parent-1' as never}
      availability={'availability' in options ? options.availability : availability()}
      parentTeamId="duo"
      parentTeamName="Duo"
      onCreated={onCreated}
    />
  );
  return { ...result, onOpenChange, onCreated };
}

/** The dialog closes with `(open, details)` on Escape and `(open)` from the success path. */
function closedCalls(onOpenChange: (open: boolean) => void): number {
  return vi.mocked(onOpenChange).mock.calls.filter((call) => (call as unknown[])[0] === false)
    .length;
}

describe('CreateBreakoutRoomDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createRoom.mockResolvedValue({ chatroomId: 'room-9' });
    mocks.retireRoom.mockResolvedValue(undefined);
    mocks.restartRoom.mockResolvedValue(undefined);
    mocks.markSeen.mockResolvedValue(undefined);
  });

  it('defaults to the parent team, a blank name and the parent workspace machine', () => {
    renderDialog();

    expect(screen.getByText('New breakout room')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Runs in its own Docker container, with its own workspace copy, conversation and team.'
      )
    ).toBeInTheDocument();

    const name = screen.getByLabelText('Name');
    expect(name).toHaveValue('');
    expect(name).toHaveAttribute('placeholder', 'Leave blank to auto-name');

    expect(screen.getByText('Duo')).toBeInTheDocument();
    expect(screen.getByText("laptop-m2 · parent's primary workspace")).toBeInTheDocument();
    expect(screen.getByText('Claude token: stored on laptop-m2')).toBeInTheDocument();
  });

  it('creates with the parent team and no name key when the name is blank', async () => {
    const user = userEvent.setup();
    const { onOpenChange, onCreated } = renderDialog();

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    const args = mocks.createRoom.mock.calls[0][0];
    expect(args).toEqual({
      parentChatroomId: 'parent-1',
      clientRequestId: expect.any(String),
      teamStructureId: 'duo',
    });
    expect(args.name).toBeUndefined();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCreated).toHaveBeenCalledWith('room-9');
    expect(closedCalls(onOpenChange)).toBe(1);
  });

  it('trims a typed name before sending it', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText('Name'), '  Prod hotfix  ');
    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0].name).toBe('Prod hotfix');
  });

  it.each([
    [
      'parent_no_primary_workspace',
      'This chatroom has no primary workspace. Select a workspace first.',
    ],
    [
      'parent_archived',
      'This chatroom is archived, so new breakout rooms cannot be created. Existing rooms stay readable.',
    ],
    ['machine_offline', 'laptop-m2 is offline. Rooms can be created when it reconnects.'],
    ['docker_not_installed', 'Docker is not installed on laptop-m2. Install Docker, then refresh.'],
    [
      'docker_engine_down',
      'Docker is installed on laptop-m2, but its engine is not responding. Start Docker, then refresh.',
    ],
    [
      'docker_unknown',
      "Docker status on laptop-m2 is not known yet. Refresh the machine's capabilities.",
    ],
    [
      'claude_credential_missing',
      'No Claude token is stored on laptop-m2. Run this command on that machine:',
    ],
    [
      'running_cap_reached',
      'laptop-m2 already runs 3 breakout rooms: Breakout 1, Breakout 2, Breakout 3. Stop or retire one to create another.',
    ],
    [
      'active_cap_reached',
      'This chatroom already has 20 active breakout rooms. Retire one to create another.',
    ],
  ] as const)('disables Create and explains %s once', (blockedReason, copy) => {
    renderDialog({
      availability: availability({
        canCreate: false,
        blockedReason,
        runningCount: 3,
        runningRoomNames: ['Breakout 1', 'Breakout 2', 'Breakout 3'],
      }),
    });

    expect(screen.getByTestId('create-breakout-room-submit')).toBeDisabled();
    expect(screen.getByTestId('breakout-availability-notice')).toHaveTextContent(copy);
    expect(screen.queryByTestId('create-breakout-room-reason')).toBeNull();
  });

  it('disables Create and reports that availability is still being checked', () => {
    renderDialog({ availability: undefined });

    expect(screen.getByTestId('create-breakout-room-submit')).toBeDisabled();
    expect(screen.getByTestId('create-breakout-room-reason')).toHaveTextContent(
      'Checking Docker and credentials…'
    );
  });

  it('shows the submitting state and disables the form controls', async () => {
    const user = userEvent.setup();
    mocks.createRoom.mockReturnValue(new Promise(() => {}));
    renderDialog();

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    const submit = screen.getByTestId('create-breakout-room-submit');
    expect(submit).toHaveTextContent('Creating…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toBeDisabled();
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('keeps the dialog open and shows the mapped refusal inline', async () => {
    const user = userEvent.setup();
    mocks.createRoom.mockRejectedValue(
      new ConvexError({ code: 'BREAKOUT_DOCKER_NOT_READY', message: 'x' })
    );
    const { onOpenChange } = renderDialog();

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    const error = await screen.findByTestId('create-breakout-room-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Docker is not ready on this machine. Check the notice above.');
    expect(closedCalls(onOpenChange)).toBe(0);
    const submit = screen.getByTestId('create-breakout-room-submit');
    expect(submit).toHaveTextContent('Create room');
    expect(submit).toBeEnabled();
  });

  it('closes on Escape without creating', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(closedCalls(onOpenChange)).toBe(1));
    expect(mocks.createRoom).not.toHaveBeenCalled();
  });

  it('submits from the name field with Enter when creatable', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText('Name'), 'Hotfix{Enter}');

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0].name).toBe('Hotfix');
  });
});
