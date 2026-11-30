import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConvexError } from 'convex/values';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BreakoutRoomsView } from './BreakoutRoomsView';
import { MACHINE_NOT_SEED_MACHINE_REASON } from '../lib/breakoutCopy';
import type {
  BreakoutAvailability,
  BreakoutRoomRow,
  BreakoutRoomSummary,
} from '../lib/breakoutCopy';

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

const mocks = vi.hoisted(() => ({
  rooms: undefined as readonly BreakoutRoomRow[] | undefined,
  availability: undefined as BreakoutAvailability | undefined,
  retired: [] as BreakoutRoomSummary[],
  throwOnRooms: false,
  createRoom: vi.fn(),
  retireRoom: vi.fn(),
  restartRoom: vi.fn(),
}));

vi.mock('../hooks/useBreakoutRooms', () => ({
  BREAKOUT_RETIRED_PAGE_SIZE: 20,
  useBreakoutRooms: () => {
    if (mocks.throwOnRooms) throw new Error('boom');
    return mocks.rooms;
  },
  useBreakoutAvailability: () => mocks.availability,
  useBreakoutRetiredRooms: (_parentId: unknown, enabled: boolean) =>
    enabled ? { results: mocks.retired, status: 'Exhausted', loadMore: vi.fn() } : undefined,
}));

vi.mock('../hooks/useBreakoutRoomActions', () => ({
  useBreakoutRoomActions: () => ({
    createRoom: mocks.createRoom,
    retireRoom: mocks.retireRoom,
    restartRoom: mocks.restartRoom,
    markSeen: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useChatroomTeam', () => ({
  useChatroomTeam: () => ({
    structure: null,
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: [],
    entryPoint: undefined,
    isLoading: false,
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn(),
  useSessionQuery: () => undefined,
}));

function available(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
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

function room(overrides: Partial<BreakoutRoomRow> = {}): BreakoutRoomRow {
  return {
    chatroomId: 'room-1' as never,
    name: 'Breakout 1',
    teamStructureId: 'duo',
    teamName: 'duo',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    machineOnline: true,
    lifecycle: 'running',
    displayStatus: 'running',
    needsUser: false,
    attentionReasons: [],
    createdAt: 1,
    lifecycleUpdatedAt: 1,
    ...overrides,
  };
}

const ROOM_1 = room({ chatroomId: 'room-1' as never, name: 'Breakout 1' });
const ROOM_2 = room({ chatroomId: 'room-2' as never, name: 'Breakout 2' });

function renderView(overrides: { onOpenRoom?: (chatroomId: string) => void } = {}) {
  const onOpenRoom = overrides.onOpenRoom ?? vi.fn();
  const result = render(
    <BreakoutRoomsView parentChatroomId={'parent-1' as never} onOpenRoom={onOpenRoom} />
  );
  return { ...result, onOpenRoom };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rooms = undefined;
  mocks.availability = undefined;
  mocks.retired = [];
  mocks.throwOnRooms = false;
  mocks.createRoom.mockResolvedValue({ chatroomId: 'room-9' });
  mocks.retireRoom.mockResolvedValue(undefined);
  mocks.restartRoom.mockResolvedValue(undefined);
});

describe('BreakoutRoomsView', () => {
  it('shows the loading state before the list answers', () => {
    mocks.availability = available();
    renderView();

    expect(screen.getByTestId('breakout-rooms-loading')).toBeInTheDocument();
  });

  it('shows the empty state with an enabled create action', () => {
    mocks.rooms = [];
    mocks.availability = available();
    renderView();

    expect(screen.getByTestId('breakout-rooms-empty')).toBeInTheDocument();
    expect(screen.getByTestId('breakout-rooms-new')).toBeEnabled();
  });

  it('lists the parent rooms with a count in the heading', () => {
    mocks.rooms = [ROOM_1, ROOM_2];
    mocks.availability = available();
    renderView();

    expect(screen.getByText('Breakout Rooms · 2 rooms')).toBeInTheDocument();
    const list = screen.getByTestId('breakout-room-list');
    expect(within(list).getByText('Breakout 1')).toBeInTheDocument();
    expect(within(list).getByText('Breakout 2')).toBeInTheDocument();
  });

  it('disables create and explains the blocked reason', () => {
    mocks.rooms = [];
    mocks.availability = available({ canCreate: false, blockedReason: 'docker_engine_down' });
    renderView();

    const copy =
      'Docker is installed on laptop-m2, but its engine is not responding. Start Docker, then refresh.';
    expect(screen.getByTestId('breakout-availability-notice')).toHaveTextContent(copy);
    const newButton = screen.getByTestId('breakout-rooms-new');
    expect(newButton).toBeDisabled();
    expect(newButton).toHaveAttribute('title', copy);
  });

  it('renders the load-error boundary when the list query throws', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.throwOnRooms = true;
    renderView();

    expect(screen.getByTestId('breakout-rooms-load-error')).toHaveAttribute('role', 'alert');
    consoleError.mockRestore();
  });

  it('opens a room from its row', async () => {
    const user = userEvent.setup();
    mocks.rooms = [ROOM_1, ROOM_2];
    mocks.availability = available();
    const { onOpenRoom } = renderView();

    await user.click(screen.getAllByTestId('breakout-room-row')[1]);
    expect(onOpenRoom).toHaveBeenCalledWith('room-2');
  });

  it('drives create, the status line, retire and the retired section end to end', async () => {
    const user = userEvent.setup();
    mocks.rooms = [];
    mocks.availability = available();
    const { rerender, onOpenRoom } = renderView();

    // Create with a blank name: the dialog sends no `name` key.
    await user.click(screen.getByTestId('breakout-rooms-new'));
    expect(screen.getByTestId('create-breakout-room-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('create-breakout-room-submit'));

    await waitFor(() => expect(mocks.createRoom).toHaveBeenCalledTimes(1));
    expect(mocks.createRoom.mock.calls[0][0]).toMatchObject({
      parentChatroomId: 'parent-1',
      teamStructureId: 'duo',
    });
    expect(mocks.createRoom.mock.calls[0][0].name).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId('create-breakout-room-dialog')).toBeNull());

    // The reactive row arrives with the auto-name and the view announces it.
    mocks.rooms = [
      room({
        chatroomId: 'room-9' as never,
        name: 'Breakout 4',
        lifecycle: 'provisioning',
        displayStatus: 'starting',
      }),
    ];
    rerender(<BreakoutRoomsView parentChatroomId={'parent-1' as never} onOpenRoom={onOpenRoom} />);

    await waitFor(() =>
      expect(screen.getByTestId('breakout-rooms-status')).toHaveTextContent(
        'Breakout 4 is starting.'
      )
    );
    expect(screen.getByText('Breakout 4')).toBeInTheDocument();

    // Retire from the row menu and confirm in the dialog.
    await user.click(screen.getByTestId('breakout-room-actions'));
    await user.click(await screen.findByTestId('breakout-room-retire'));
    expect(screen.getByTestId('retire-breakout-room-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('retire-breakout-room-confirm'));

    await waitFor(() => expect(mocks.retireRoom).toHaveBeenCalledTimes(1));
    expect(mocks.retireRoom).toHaveBeenCalledWith('room-9');

    // The room leaves the active list and shows under Retired once expanded.
    mocks.rooms = [];
    mocks.retired = [
      {
        chatroomId: 'room-9' as never,
        name: 'Breakout 4',
        teamName: 'duo',
        machineName: 'laptop-m2',
        retiredAt: Date.now(),
        retiredReason: 'user',
      },
    ];
    rerender(<BreakoutRoomsView parentChatroomId={'parent-1' as never} onOpenRoom={onOpenRoom} />);

    expect(screen.queryByTestId('breakout-room-list')).toBeNull();
    expect(screen.queryByTestId('breakout-room-row')).toBeNull();
    await user.click(screen.getByTestId('breakout-retired-trigger'));
    expect(await screen.findByTestId('breakout-retired-row')).toHaveTextContent('Breakout 4');
  });

  it('reports a restart refusal inline', async () => {
    const user = userEvent.setup();
    mocks.rooms = [room({ lifecycle: 'stopped', displayStatus: 'stopped' })];
    mocks.availability = available();
    mocks.restartRoom.mockRejectedValue(
      new ConvexError({ code: 'BREAKOUT_RUNNING_CAP_REACHED', message: 'x' })
    );
    renderView();

    await user.click(screen.getByTestId('breakout-room-restart'));

    expect(await screen.findByTestId('breakout-restart-error')).toHaveTextContent(
      'This machine already runs the maximum number of breakout rooms. Stop or retire one to create another.'
    );
  });

  it('disables restart for a stopped room on another machine and still explains create', () => {
    mocks.rooms = [
      room({ lifecycle: 'stopped', displayStatus: 'stopped', machineId: 'machine-2' }),
    ];
    mocks.availability = available();
    renderView();

    expect(screen.getByTestId('breakout-room-restart')).toBeDisabled();
    expect(screen.getByTestId('breakout-room-restart')).toHaveAttribute(
      'title',
      MACHINE_NOT_SEED_MACHINE_REASON
    );
    expect(screen.getByTestId('breakout-rooms-new')).toBeEnabled();
  });
});
