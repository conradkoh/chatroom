import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSelector } from './ChatroomSelector';
import type { ChatroomWithStatus } from '../context/ChatroomListingContext';

import type { UseConnectedMachinesResult } from '@/hooks/useConnectedMachines';
import { getDaemonStartCommand } from '@/lib/environment';
import type { UserMachine } from '@/modules/chatroom/types/machine';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  prefetch: vi.fn(),
  pathname: '/app',
  searchParams: {
    create: null as string | null,
  } as Record<string, string | null>,
  listing: {
    chatrooms: undefined as ChatroomWithStatus[] | undefined,
    statuses: new Map(),
    isLoading: false,
    activeEphemeralParentIds: new Set<string>(),
  },
}));

const machinesMock = vi.hoisted(() => {
  const deskMachine: UserMachine = {
    machineId: 'machine-1',
    hostname: 'desk',
    os: 'darwin',
    registeredAt: 1,
  };
  // Derives connectedMachines from machines and connected ids, so fixtures cannot disagree.
  function buildResult(overrides?: {
    machines?: UserMachine[];
    connectedMachineIds?: ReadonlySet<string>;
    isLoading?: boolean;
  }): UseConnectedMachinesResult {
    const machines = overrides?.machines ?? [];
    const connectedMachineIds = overrides?.connectedMachineIds ?? new Set<string>();
    return {
      machines,
      connectedMachines: machines.filter((machine) => connectedMachineIds.has(machine.machineId)),
      connectedMachineIds,
      isLoading: overrides?.isLoading ?? false,
    };
  }
  return {
    deskMachine,
    buildResult,
    current: buildResult({
      machines: [deskMachine],
      connectedMachineIds: new Set<string>(['machine-1']),
    }),
  };
});

vi.mock('@/hooks/useConnectedMachines', () => ({
  useConnectedMachines: () => machinesMock.current,
}));

vi.mock('@/modules/auth/AuthProvider', () => ({
  useCurrentUser: () => ({ _id: 'user-1' }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, prefetch: mocks.prefetch, back: vi.fn() }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams[key] ?? null }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The wizard replaces the list at `?create=true`; this spec only asserts the strip is absent there.
vi.mock('../features/new-chatroom/NewChatroomWizard', () => ({
  NewChatroomWizard: () => <div data-testid="new-chatroom-wizard" />,
}));

vi.mock('../hooks/useChatroomListingStatuses', () => ({
  useChatroomListingStatuses: () => mocks.listing,
}));

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));

vi.mock('../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({ ephemeralChildrenByParentId: new Map() }),
}));

vi.mock('../hooks/useChatroomStatus', () => ({
  useChatroomStatus: () => ({ status: undefined }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionId: () => ['session-1', () => {}],
}));

// The menu is covered by its own component; here it only needs to render its trigger.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children, ...props }: { children: React.ReactNode }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuSeparator: () => null,
  DropdownMenuItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('./LifecycleConfirmDialog', () => ({
  LifecycleConfirmDialog: () => null,
}));

function chatroom(id: string, name: string): ChatroomWithStatus {
  return {
    _id: id,
    _creationTime: 1,
    status: 'active',
    name,
    teamName: 'Duo',
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
  } as ChatroomWithStatus;
}

function setConnectedMachine() {
  machinesMock.current = machinesMock.buildResult({
    machines: [machinesMock.deskMachine],
    connectedMachineIds: new Set<string>(['machine-1']),
  });
}

function setNoMachine() {
  machinesMock.current = machinesMock.buildResult();
}

function setRegisteredOfflineMachine() {
  machinesMock.current = machinesMock.buildResult({ machines: [machinesMock.deskMachine] });
}

function setMachinesLoading() {
  machinesMock.current = machinesMock.buildResult({ isLoading: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  setConnectedMachine();
  mocks.pathname = '/app';
  mocks.searchParams.create = null;
  mocks.listing = {
    chatrooms: undefined,
    statuses: new Map(),
    isLoading: false,
    activeEphemeralParentIds: new Set<string>(),
  };
});

describe('ChatroomSelector browser', () => {
  it('renders each chatroom name', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room'), chatroom('room-b', 'Beta room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByText('Alpha room')).toBeTruthy();
    expect(screen.getByText('Beta room')).toBeTruthy();
  });

  it('narrows the list as the user searches', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room'), chatroom('room-b', 'Beta room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
      target: { value: 'alpha' },
    });

    expect(screen.getByText('Alpha room')).toBeTruthy();
    expect(screen.queryByText('Beta room')).toBeNull();
  });

  it('names an unnamed chatroom Chatroom', () => {
    const unnamed = { ...chatroom('room-unnamed', ''), teamName: undefined } as ChatroomWithStatus;
    mocks.listing.chatrooms = [unnamed];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByText('Chatroom')).toBeTruthy();
    expect(screen.queryByText('Team')).toBeNull();
  });

  it('shows Step 1 done with no daemon command and Step 2 enabled when a machine is connected', () => {
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeTruthy();
    expect(screen.getByText('A machine is connected.')).toBeTruthy();
    expect(screen.queryByTestId('first-login-step1-command')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    const step2 = screen.getByRole('button', { name: 'Create New Chatroom' });
    expect(step2).toBeEnabled();
    fireEvent.click(step2);
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith('/app?create=true');
  });

  it('opens the new chatroom wizard from "+ New"', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '+ New' }));

    expect(mocks.push).toHaveBeenCalledWith('/app?create=true');
  });

  it('warms the chatroom route so the first tap does not wait for the route chunk', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(mocks.prefetch).toHaveBeenCalledWith('/app/chatroom');
  });
});

describe('ChatroomSelector section tabs', () => {
  it('shows the Chatrooms | Machines strip with a populated list', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByTestId('app-section-tabs')).toBeTruthy();
    expect(screen.getByTestId('app-section-tab-chatrooms').getAttribute('aria-current')).toBe(
      'page'
    );
  });

  it('shows the strip in the empty state', () => {
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeTruthy();
    expect(screen.getByTestId('app-section-tabs')).toBeTruthy();
  });

  it('hides the strip while the listing loads', () => {
    mocks.listing = {
      chatrooms: [],
      statuses: new Map(),
      isLoading: true,
      activeEphemeralParentIds: new Set<string>(),
    };
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByText('Loading chatrooms...')).toBeTruthy();
    expect(screen.queryByTestId('app-section-tabs')).toBeNull();
  });

  it('hides the strip when the create wizard replaces the list', () => {
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room')];
    mocks.searchParams.create = 'true';
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByTestId('new-chatroom-wizard')).toBeTruthy();
    expect(screen.queryByTestId('app-section-tabs')).toBeNull();
  });
});

describe('ChatroomSelector first-login onboarding', () => {
  it('shows the daemon command and a disabled Step 2 when no machine is registered', () => {
    setNoMachine();
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(
      screen.getByText(
        'No machine is connected yet. Start the chatroom daemon on a machine, then this page updates on its own.'
      )
    ).toBeTruthy();
    expect(screen.getByTestId('first-login-step1-command').textContent).toBe(
      getDaemonStartCommand('user-1')
    );
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    const step2 = screen.getByRole('button', { name: 'Create New Chatroom' });
    expect(step2).toBeDisabled();
    expect(screen.getByText('Connect a machine in Step 1 first.')).toBeTruthy();
    fireEvent.click(step2);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('says a registered machine must connect and does not claim no machine exists', () => {
    setRegisteredOfflineMachine();
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(
      screen.getByText(
        'A machine is registered but not connected. Start the chatroom daemon on that machine, then this page updates on its own.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/No machine is connected yet/)).toBeNull();
    expect(screen.queryByText('No machines yet')).toBeNull();
    expect(screen.getByTestId('first-login-step1-command').textContent).toBe(
      getDaemonStartCommand('user-1')
    );
    const step2 = screen.getByRole('button', { name: 'Create New Chatroom' });
    expect(step2).toBeDisabled();
  });

  it('shows loading with no command, no done state, and no enabled Step 2 while machines load', () => {
    setMachinesLoading();
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByText('Checking your machines...')).toBeTruthy();
    expect(screen.queryByTestId('first-login-step1-command')).toBeNull();
    expect(screen.queryByText('A machine is connected.')).toBeNull();
    const step2 = screen.getByRole('button', { name: 'Create New Chatroom' });
    expect(step2).toBeDisabled();
    expect(screen.getByText('Available once your machines finish loading.')).toBeTruthy();
    fireEvent.click(step2);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('copies the exact daemon command and flips the label to Copied!', async () => {
    setNoMachine();
    mocks.listing.chatrooms = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ChatroomSelector onSelect={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByRole('button', { name: 'Copied!' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(getDaemonStartCommand('user-1'));
  });

  it('marks Step 1 done and enables Step 2 live when a machine connects, with no reload', () => {
    setNoMachine();
    mocks.listing.chatrooms = [];
    const onSelect = vi.fn();
    const { rerender } = render(<ChatroomSelector onSelect={onSelect} />);
    expect(screen.getByTestId('first-login-step1-command')).toBeTruthy();

    setConnectedMachine();
    rerender(<ChatroomSelector onSelect={onSelect} />);

    expect(screen.getByText('A machine is connected.')).toBeTruthy();
    expect(screen.queryByTestId('first-login-step1-command')).toBeNull();
    const step2 = screen.getByRole('button', { name: 'Create New Chatroom' });
    expect(step2).toBeEnabled();
  });

  it('keeps the Machines tab linking to /app/machines in the empty state', () => {
    setNoMachine();
    mocks.listing.chatrooms = [];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByTestId('app-section-tab-machines').getAttribute('href')).toBe(
      '/app/machines'
    );
  });

  it('shows no onboarding steps when the user has a chatroom', () => {
    setConnectedMachine();
    mocks.listing.chatrooms = [chatroom('room-a', 'Alpha room')];
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.queryByTestId('first-login-onboarding')).toBeNull();
    expect(screen.queryByText('Set up a machine')).toBeNull();
    expect(screen.getByText('Alpha room')).toBeTruthy();
  });
});
