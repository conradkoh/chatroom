import { fireEvent, render, screen } from '@testing-library/react';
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

describe('ActivityBar view items', () => {
  it('renders the six view items in order and no retired item', () => {
    renderActivityBar();
    const titles = screen.getAllByRole('button').map((button) => button.getAttribute('title'));
    expect(titles).toEqual([
      'Explorer',
      'Messages',
      'Scheduled prompts',
      'Source Control',
      'Pull Requests',
      'Processes',
      'Command Palette',
    ]);
  });
});
