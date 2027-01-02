import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomTitleEditor } from './ChatroomTitleEditor';

import { getLocalManagerUrl } from '@/lib/environment';

const mocks = vi.hoisted(() => ({
  getLifecycleImpacts: vi.fn(),
  complete: vi.fn(),
  useSessionQuery: vi.fn((_query: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    return mocks.getLifecycleImpacts();
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args: unknown) => mocks.useSessionQuery(query, args),
  useSessionMutation: (mutation: unknown) =>
    String(mutation).split('.').pop() === 'complete' ? mocks.complete : vi.fn(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getLifecycleImpacts: 'chatrooms.getLifecycleImpacts',
      complete: 'chatrooms.complete',
    },
  },
}));

vi.mock('@/lib/environment', () => ({
  getLocalManagerUrl: vi.fn(),
}));

const mockedGetLocalManagerUrl = vi.mocked(getLocalManagerUrl);

vi.mock('./useChatroomTitleEditor', () => ({
  useChatroomTitleEditor: () => ({
    isEditing: false,
    editedName: '',
    setEditedName: vi.fn(),
    isPending: false,
    handleStartEdit: vi.fn(),
    handleCancel: vi.fn(),
    handleSave: vi.fn(),
  }),
}));

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Chatroom:.*Open menu/i }));
  // Base UI mounts the menu portal asynchronously after the trigger click.
  await waitFor(() => expect(screen.getByText('Switch Chatrooms')).toBeInTheDocument());
  return user;
}

describe('ChatroomTitleEditor menu', () => {
  const base = {
    displayName: 'Demo Room',
    chatroomId: 'room1',
    activityStatus: 'active' as const,
    canComplete: true,
    onOpenSettings: vi.fn(),
    onSwitchChatrooms: vi.fn(),
    onOpenProfile: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetLocalManagerUrl.mockReturnValue(null);
    mocks.getLifecycleImpacts.mockReturnValue({ action: 'complete', impacts: [] });
    mocks.complete.mockResolvedValue({ success: true, disabledPromptCount: 0 });
  });

  it('shows shared items and calls switcher + profile', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);
    const user = await openMenu();
    expect(screen.getByText('Edit Name')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    await user.click(screen.getByText('Switch Chatrooms'));
    expect(base.onSwitchChatrooms).toHaveBeenCalled();

    await openMenu();
    await user.click(screen.getByText('User Profile'));
    expect(base.onOpenProfile).toHaveBeenCalled();
  });

  it('desktop: shows Enable Focus Mode when inactive', async () => {
    const onEnableFocusMode = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop
        focusModeActive={false}
        onEnableFocusMode={onEnableFocusMode}
        onDisableFocusMode={vi.fn()}
      />
    );
    const user = await openMenu();
    expect(screen.queryByText('Show Agent Sidebar')).not.toBeInTheDocument();
    await user.click(screen.getByText('Enable Focus Mode'));
    expect(onEnableFocusMode).toHaveBeenCalled();
  });

  it('desktop: shows Disable Focus Mode when active', async () => {
    const onDisableFocusMode = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop
        focusModeActive
        onEnableFocusMode={vi.fn()}
        onDisableFocusMode={onDisableFocusMode}
      />
    );
    const user = await openMenu();
    await user.click(screen.getByText('Disable Focus Mode'));
    expect(onDisableFocusMode).toHaveBeenCalled();
  });

  it('mobile: shows Show Agent Sidebar and hides focus mode', async () => {
    const onShowAgentsSidebar = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop={false}
        onShowAgentsSidebar={onShowAgentsSidebar}
        onEnableFocusMode={vi.fn()}
        onDisableFocusMode={vi.fn()}
      />
    );
    const user = await openMenu();
    expect(screen.queryByText('Enable Focus Mode')).not.toBeInTheDocument();
    expect(screen.queryByText('Disable Focus Mode')).not.toBeInTheDocument();
    await user.click(screen.getByText('Show Agent Sidebar'));
    expect(onShowAgentsSidebar).toHaveBeenCalled();
  });

  it('does not show Back to chatroom list', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);
    await openMenu();
    expect(screen.queryByText('Back to chatroom list')).not.toBeInTheDocument();
  });

  it('renders chat status indicator left of title', () => {
    render(<ChatroomTitleEditor {...base} activityStatus="working" isDesktop />);
    const indicator = screen.getByLabelText('Agents are working on tasks');
    expect(indicator).toHaveClass('bg-chatroom-status-info');
    expect(screen.getByText('Demo Room')).toBeInTheDocument();
  });

  it('renders a muted loading indicator without labeling it idle', () => {
    render(<ChatroomTitleEditor {...base} activityStatus={undefined} isDesktop />);
    const indicator = screen.getByLabelText('Loading agent status');
    expect(indicator).toHaveClass('bg-chatroom-text-muted');
    expect(screen.queryByLabelText('No agents online')).not.toBeInTheDocument();
  });

  it('desktop: focus mode toggle enables focus mode without opening menu', async () => {
    const onEnableFocusMode = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop
        focusModeActive={false}
        onEnableFocusMode={onEnableFocusMode}
        onDisableFocusMode={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Enable focus mode' }));
    expect(onEnableFocusMode).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Edit Name')).not.toBeInTheDocument();
  });

  it('desktop: focus mode toggle disables focus mode when active', async () => {
    const onDisableFocusMode = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop
        focusModeActive
        onEnableFocusMode={vi.fn()}
        onDisableFocusMode={onDisableFocusMode}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Disable focus mode' }));
    expect(onDisableFocusMode).toHaveBeenCalledTimes(1);
  });

  it('mobile: hides focus mode toggle', () => {
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop={false}
        onEnableFocusMode={vi.fn()}
        onDisableFocusMode={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /focus mode/i })).not.toBeInTheDocument();
  });

  it('hides Chatroom Local Manager when getLocalManagerUrl returns null', async () => {
    mockedGetLocalManagerUrl.mockReturnValue(null);
    render(<ChatroomTitleEditor {...base} isDesktop />);
    await openMenu();
    expect(screen.queryByText('Chatroom Local Manager')).not.toBeInTheDocument();
  });

  it('shows Chatroom Local Manager when getLocalManagerUrl returns a URL', async () => {
    mockedGetLocalManagerUrl.mockReturnValue('http://localhost:3847');
    render(<ChatroomTitleEditor {...base} isDesktop />);
    await openMenu();
    expect(screen.getByText('Chatroom Local Manager')).toBeInTheDocument();
  });

  it('shows View Ephemeral Chatrooms below 1024px and opens the sheet', async () => {
    const onViewEphemeralChatrooms = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop={false}
        onViewEphemeralChatrooms={onViewEphemeralChatrooms}
      />
    );

    const user = await openMenu();
    const rows = screen.getAllByRole('menuitem');
    const switchIndex = rows.findIndex((row) => row.textContent?.includes('Switch Chatrooms'));
    const ephemeralIndex = rows.findIndex((row) =>
      row.textContent?.includes('View Ephemeral Chatrooms')
    );
    expect(ephemeralIndex).toBe(switchIndex + 1);

    await user.click(screen.getByText('View Ephemeral Chatrooms'));
    expect(onViewEphemeralChatrooms).toHaveBeenCalledTimes(1);
  });

  // At 900px the dashboard supplies the action while this 768px flag is true, so the
  // row must not depend on it. The 1024px gate belongs to the dashboard.
  it('shows View Ephemeral Chatrooms whenever the dashboard supplies the action', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop onViewEphemeralChatrooms={vi.fn()} />);

    await openMenu();
    expect(screen.getByText('View Ephemeral Chatrooms')).toBeInTheDocument();
  });

  it('hides View Ephemeral Chatrooms when the dashboard supplies no action', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);

    await openMenu();
    expect(screen.queryByText('View Ephemeral Chatrooms')).not.toBeInTheDocument();
  });

  it('shows New Ephemeral Chatroom directly above View Ephemeral Chatrooms and calls the action', async () => {
    const onNewEphemeralChatroom = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop={false}
        onViewEphemeralChatrooms={vi.fn()}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
      />
    );

    const user = await openMenu();
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());
    expect(labels.indexOf('New Ephemeral Chatroom')).toBe(
      labels.indexOf('View Ephemeral Chatrooms') - 1
    );

    const item = screen.getByTestId('menu-new-ephemeral-chatroom');
    expect(item).toHaveTextContent('New Ephemeral Chatroom');
    await user.click(item);
    expect(onNewEphemeralChatroom).toHaveBeenCalledTimes(1);
  });

  it('disables New Ephemeral Chatroom and shows the reason when ineligible', async () => {
    const onNewEphemeralChatroom = vi.fn();
    render(
      <ChatroomTitleEditor
        {...base}
        isDesktop={false}
        onViewEphemeralChatrooms={vi.fn()}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        newEphemeralDisabled
        newEphemeralReason="The workspace host is offline."
      />
    );

    const user = await openMenu();
    const item = screen.getByTestId('menu-new-ephemeral-chatroom');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('menu-new-ephemeral-chatroom-reason')).toHaveTextContent(
      'The workspace host is offline.'
    );
    await user.click(item);
    expect(onNewEphemeralChatroom).not.toHaveBeenCalled();
  });

  it('hides New Ephemeral Chatroom when the dashboard supplies no action', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop={false} onViewEphemeralChatrooms={vi.fn()} />);

    await openMenu();
    expect(
      screen.queryByRole('menuitem', { name: /New Ephemeral Chatroom/ })
    ).not.toBeInTheDocument();
  });

  it('shows Mark as Complete directly after Settings with a neutral item and a red icon', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);

    await openMenu();
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());
    expect(labels.indexOf('Mark as Complete')).toBe(labels.indexOf('Settings') + 1);

    const completeItem = screen.getByRole('menuitem', { name: 'Mark as Complete' });
    expect(completeItem).not.toHaveClass('text-chatroom-status-error');
    expect(completeItem).toBeEnabled();
    const completeIcon = completeItem.querySelector('svg');
    expect(completeIcon).toHaveClass('lucide-circle-check-big');
    expect(completeIcon).toHaveClass('text-chatroom-status-error');
    expect(document.querySelectorAll('[data-slot="dropdown-menu-separator"]')).toHaveLength(2);
  });

  it('hides Edit Name while the header shows a composed child name', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop canEditName={false} />);

    await openMenu();
    expect(screen.queryByText('Edit Name')).toBeNull();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
    expect(screen.getByText('Switch Chatrooms')).toBeInTheDocument();
  });

  it('hides Mark as Complete for a completed chatroom without a disabled item', async () => {
    render(<ChatroomTitleEditor {...base} canComplete={false} isDesktop />);

    await openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Complete' })).toBeNull();
    expect(document.querySelectorAll('[data-slot="dropdown-menu-separator"]')).toHaveLength(1);
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item).toBeEnabled();
    }
  });

  it('opens the main-room confirmation dialog from Mark as Complete without completing', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);
    const user = await openMenu();

    await user.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));

    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Mark this chat as complete?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This chat will be moved to the Completed tab. You can still view its history.'
      )
    ).toBeInTheDocument();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('returns focus to the header trigger after cancelling the completion dialog', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop />);
    const trigger = screen.getByRole('button', { name: /Chatroom: Demo Room\. Open menu/i });
    const user = await openMenu();

    await user.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('opens the ephemeral-child dialog copy and skips lifecycle impacts', async () => {
    render(<ChatroomTitleEditor {...base} isDesktop completeVariant="ephemeral-child" />);
    const user = await openMenu();

    await user.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();
    expect(mocks.getLifecycleImpacts).not.toHaveBeenCalled();
  });
});
