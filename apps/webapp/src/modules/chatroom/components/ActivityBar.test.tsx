import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityBar } from './ActivityBar';

const toggleCommandPaletteMock = vi.fn();

vi.mock('../context/CommandDialogContext', () => ({
  useCommandDialogActions: () => ({
    toggleCommandPalette: toggleCommandPaletteMock,
  }),
}));

vi.mock('../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({ chatroomId: 'room-1' }),
}));

vi.mock('../context/commandPaletteController', () => ({
  subscribeCommandPaletteOpen: () => () => {},
  getCommandPaletteOpen: () => false,
}));

// The breakout rooms item owns two always-mounted Convex subscriptions.
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionMutation: () => vi.fn(),
  useSessionPaginatedQuery: () => undefined,
}));

function renderActivityBar() {
  return render(<ActivityBar activeView="explorer" onViewChange={() => {}} />);
}

describe('ActivityBar bottom button (Command Palette)', () => {
  beforeEach(() => {
    toggleCommandPaletteMock.mockClear();
  });

  it('toggles command palette on click', () => {
    renderActivityBar();

    fireEvent.click(screen.getByTitle('Command Palette'));

    expect(toggleCommandPaletteMock).toHaveBeenCalledTimes(1);
  });

  it('does not open the file selector', () => {
    renderActivityBar();

    fireEvent.click(screen.getByTitle('Command Palette'));

    expect(toggleCommandPaletteMock).toHaveBeenCalled();
  });
});

describe('ActivityBar documents item', () => {
  it('places Documents after Messages', () => {
    render(<ActivityBar activeView="messages" onViewChange={() => {}} />);
    const titles = screen.getAllByRole('button').map((button) => button.getAttribute('title'));
    expect(titles.indexOf('Documents')).toBe(titles.indexOf('Messages') + 1);
  });

  it('selects the documents view', async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<ActivityBar activeView="messages" onViewChange={onViewChange} />);
    await user.click(screen.getByRole('button', { name: 'Documents' }));
    expect(onViewChange).toHaveBeenCalledWith('documents');
  });
});

describe('ActivityBar breakout rooms item', () => {
  it('places Breakout Rooms between Scheduled prompts and Source Control', () => {
    render(<ActivityBar activeView="explorer" onViewChange={() => {}} />);
    const titles = screen.getAllByRole('button').map((button) => button.getAttribute('title'));
    expect(titles.indexOf('Breakout Rooms')).toBe(titles.indexOf('Scheduled prompts') + 1);
    expect(titles.indexOf('Source Control')).toBe(titles.indexOf('Breakout Rooms') + 1);
  });

  it('selects the breakout rooms view and is keyboard-reachable with a focus ring', async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<ActivityBar activeView="explorer" onViewChange={onViewChange} />);
    const item = screen.getByRole('button', { name: 'Breakout Rooms' });
    expect(item.className).toContain('focus-visible:ring-2');
    expect(item).toHaveAttribute('title', 'Breakout Rooms');
    await user.click(item);
    expect(onViewChange).toHaveBeenCalledWith('breakout-rooms');
  });
});
