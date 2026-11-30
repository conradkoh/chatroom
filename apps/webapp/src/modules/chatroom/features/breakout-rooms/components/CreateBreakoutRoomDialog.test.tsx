import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConvexError } from 'convex/values';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateBreakoutRoomDialog } from './CreateBreakoutRoomDialog';
import type { BreakoutAvailability, BreakoutRoomSeed } from '../lib/breakoutCopy';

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
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentials: {
      anthropic: { configured: true },
      opencode: { configured: false },
    },
    credentialCommands: {
      anthropic: 'chatroom machine breakout-credential set',
      opencode: 'chatroom machine breakout-credential set --provider opencode',
    },
    ...overrides,
  };
}

function renderDialog(
  options: {
    availability?: BreakoutAvailability | undefined;
    onOpenChange?: (open: boolean) => void;
    onCreated?: (chatroomId: string) => void;
    seed?: BreakoutRoomSeed;
    parentTeamId?: string | undefined;
    parentTeamName?: string;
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
      parentTeamId={'parentTeamId' in options ? options.parentTeamId : 'duo'}
      parentTeamName={options.parentTeamName ?? 'Duo'}
      seed={options.seed}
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

  it('lists every stored provider credential', () => {
    renderDialog({
      availability: availability({
        credentials: {
          anthropic: { configured: true, kind: 'oauth_token' },
          opencode: { configured: true, kind: 'api_key' },
        },
      }),
    });
    expect(screen.getByText('Claude token: stored on laptop-m2')).toBeInTheDocument();
    expect(screen.getByText('OpenCode key: stored on laptop-m2')).toBeInTheDocument();
  });

  it('shows only the OpenCode line on an OpenCode-only machine', () => {
    renderDialog({
      availability: availability({
        credentials: {
          anthropic: { configured: false },
          opencode: { configured: true, kind: 'api_key' },
        },
      }),
    });
    expect(screen.queryByText('Claude token: stored on laptop-m2')).toBeNull();
    expect(screen.getByText('OpenCode key: stored on laptop-m2')).toBeInTheDocument();
  });

  it('renders the reason and one command per provider when no breakout credential is stored', () => {
    renderDialog({
      availability: availability({
        canCreate: false,
        blockedReason: 'no_breakout_credential',
        credentials: {
          anthropic: { configured: false },
          opencode: { configured: false },
        },
      }),
    });

    expect(screen.getByTestId('breakout-availability-notice')).toHaveTextContent(
      'No breakout credential is stored on laptop-m2. Store a Claude token or an OpenCode key.'
    );
    expect(screen.getByTestId('breakout-credential-command-anthropic')).toHaveTextContent(
      'chatroom machine breakout-credential set'
    );
    expect(screen.getByTestId('breakout-credential-command-opencode')).toHaveTextContent(
      'chatroom machine breakout-credential set --provider opencode'
    );
    expect(screen.getByTestId('create-breakout-room-submit')).toBeDisabled();
  });

  it('creates on an OpenCode-only machine: the stored line, no notice, submit enabled', async () => {
    const user = userEvent.setup();
    const { onCreated } = renderDialog({
      availability: availability({
        canCreate: true,
        credentials: {
          anthropic: { configured: false },
          opencode: { configured: true, kind: 'api_key' },
        },
      }),
    });

    expect(screen.getByText('OpenCode key: stored on laptop-m2')).toBeInTheDocument();
    expect(screen.queryByText('Claude token: stored on laptop-m2')).toBeNull();
    expect(screen.queryByTestId('breakout-availability-notice')).toBeNull();
    expect(screen.queryByTestId('breakout-credential-command-opencode')).toBeNull();
    expect(screen.getByTestId('create-breakout-room-submit')).not.toBeDisabled();

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith('room-9');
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
      'no_breakout_credential',
      'No breakout credential is stored on laptop-m2. Store a Claude token or an OpenCode key.',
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

describe('CreateBreakoutRoomDialog deploy seed', () => {
  const seed: BreakoutRoomSeed = {
    backlogItemId: 'bl-1' as never,
    title: 'Fix the flaky upload retry',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createRoom.mockResolvedValue({ chatroomId: 'room-9' });
  });

  it('renders the deploy copy, seed block and prefilled name', () => {
    renderDialog({ seed });

    expect(screen.getByText('Deploy to a breakout room')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Creates a room and sends this item's content as its first message. The item stays in the backlog, marked In breakout."
      )
    ).toBeInTheDocument();
    expect(screen.getByTestId('create-breakout-room-seed')).toHaveTextContent(
      'Fix the flaky upload retry'
    );
    expect(screen.getByLabelText('Name')).toHaveValue('Fix the flaky upload retry');
    expect(screen.getByTestId('create-breakout-room-submit')).toHaveTextContent('Deploy room');
  });

  it('sends backlogItemId only when seeded', async () => {
    const user = userEvent.setup();
    renderDialog({ seed });

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0]).toEqual({
      parentChatroomId: 'parent-1',
      clientRequestId: expect.any(String),
      name: 'Fix the flaky upload retry',
      teamStructureId: 'duo',
      backlogItemId: 'bl-1',
    });
  });

  it('shows Deploying… and hides the close button while submitting', async () => {
    const user = userEvent.setup();
    mocks.createRoom.mockReturnValue(new Promise(() => {}));
    renderDialog({ seed });

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    const submit = screen.getByTestId('create-breakout-room-submit');
    expect(submit).toHaveTextContent('Deploying…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toBeDisabled();
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('ignores Escape while submitting', async () => {
    const user = userEvent.setup();
    mocks.createRoom.mockReturnValue(new Promise(() => {}));
    const { onOpenChange } = renderDialog({ seed });

    await user.click(screen.getByTestId('create-breakout-room-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('create-breakout-room-submit')).toHaveAttribute('aria-busy', 'true')
    );
    await user.keyboard('{Escape}');

    expect(closedCalls(onOpenChange)).toBe(0);
    expect(screen.getByTestId('create-breakout-room-dialog')).toBeInTheDocument();
  });

  it('reports the in-flight state through onSubmittingChange', async () => {
    const user = userEvent.setup();
    const onSubmittingChange = vi.fn();
    let resolveCreate: (value: { chatroomId: string }) => void = () => {};
    mocks.createRoom.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      })
    );
    render(
      <CreateBreakoutRoomDialog
        open
        onOpenChange={vi.fn()}
        parentChatroomId={'parent-1' as never}
        availability={availability()}
        parentTeamId="duo"
        parentTeamName="Duo"
        seed={seed}
        onSubmittingChange={onSubmittingChange}
        onCreated={vi.fn()}
      />
    );

    await user.click(screen.getByTestId('create-breakout-room-submit'));
    expect(onSubmittingChange).toHaveBeenLastCalledWith(true);

    resolveCreate({ chatroomId: 'room-9' });
    await waitFor(() => expect(onSubmittingChange).toHaveBeenLastCalledWith(false));
  });

  it('reports idle before onCreated so success never reports after the host unmounts', async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const onSubmittingChange = vi.fn((value: boolean) => {
      order.push(`submitting:${value}`);
    });
    const onCreated = vi.fn(() => {
      order.push('created');
    });
    render(
      <CreateBreakoutRoomDialog
        open
        onOpenChange={vi.fn()}
        parentChatroomId={'parent-1' as never}
        availability={availability()}
        parentTeamId="duo"
        parentTeamName="Duo"
        seed={seed}
        onSubmittingChange={onSubmittingChange}
        onCreated={onCreated}
      />
    );

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['submitting:true', 'submitting:false', 'created']);
  });

  it('closes through the raw open handler on success and reports the created room', async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const { onOpenChange } = renderDialog({ seed, onCreated });

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('room-9'));
    expect(closedCalls(onOpenChange)).toBe(1);
  });

  it('renders a seeded claim refusal inline and re-enables Deploy room', async () => {
    const user = userEvent.setup();
    mocks.createRoom.mockRejectedValue(
      new ConvexError({ code: 'BACKLOG_ITEM_ALREADY_CLAIMED', message: 'x' })
    );
    const { onOpenChange } = renderDialog({ seed });

    await user.click(screen.getByTestId('create-breakout-room-submit'));

    const error = await screen.findByTestId('create-breakout-room-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('This backlog item is already deployed in a breakout room.');
    expect(closedCalls(onOpenChange)).toBe(0);
    const submit = screen.getByTestId('create-breakout-room-submit');
    expect(submit).toHaveTextContent('Deploy room');
    expect(submit).toBeEnabled();
  });
});

describe('CreateBreakoutRoomDialog team default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createRoom.mockResolvedValue({ chatroomId: 'room-9' });
  });

  it('keeps a manual team pick when the parent team arrives later', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();
    const props = {
      open: true,
      onOpenChange,
      parentChatroomId: 'parent-1' as never,
      availability: availability(),
      seed: { backlogItemId: 'bl-1' as never, title: 'Fix the flaky upload retry' },
      onCreated,
    };
    const { rerender } = render(
      <CreateBreakoutRoomDialog {...props} parentTeamId={undefined} parentTeamName="" />
    );

    await user.click(screen.getByTitle('Switch team'));
    await user.click(await screen.findByRole('option', { name: /Solo/ }));
    expect(screen.getByText('Solo')).toBeInTheDocument();

    rerender(<CreateBreakoutRoomDialog {...props} parentTeamId="duo" parentTeamName="Duo" />);
    expect(screen.getByText('Solo')).toBeInTheDocument();

    await user.click(screen.getByTestId('create-breakout-room-submit'));
    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0].teamStructureId).toBe('solo');
  });
});
