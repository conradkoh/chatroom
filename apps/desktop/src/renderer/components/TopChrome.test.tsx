// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TopChrome } from './TopChrome';
import type { ModuleId } from '../../shared/shell-contract';

afterEach(() => {
  cleanup();
});

function renderChrome(activeModule: ModuleId = 'chatroom', settingsOpen = false) {
  const onSelectModule = vi.fn();
  const onToggleSettings = vi.fn();
  const { container } = render(
    <TopChrome
      activeModule={activeModule}
      settingsOpen={settingsOpen}
      onSelectModule={onSelectModule}
      onToggleSettings={onToggleSettings}
    />
  );
  return { onSelectModule, onToggleSettings, container };
}

function segments(): HTMLElement[] {
  const nav = screen.getByRole('navigation', { name: 'Modules' });
  return within(nav).getAllByRole('button');
}

describe('TopChrome', () => {
  it('renders the 48 px header with the two switcher segments in order', () => {
    const { container } = renderChrome();

    expect(container.querySelector('header')).toHaveClass('h-12');
    const [chatroom, machine] = segments();
    expect(segments()).toHaveLength(2);
    expect(chatroom).toHaveTextContent('chatroom');
    expect(machine).toHaveTextContent('machine');
  });

  it('marks the active segment pressed with the accent fill and mutes the inactive one', () => {
    renderChrome('chatroom');

    const [chatroom, machine] = segments();
    expect(chatroom).toHaveAttribute('aria-pressed', 'true');
    expect(chatroom.className).toContain('bg-chatroom-accent');
    expect(chatroom.className).toContain('text-chatroom-text-on-accent');
    expect(machine).toHaveAttribute('aria-pressed', 'false');
    expect(machine.className).toContain('text-chatroom-text-muted');
    expect(machine.className).toContain('hover:bg-chatroom-bg-hover');
    expect(chatroom.className).toContain('w-[120px]');
    expect(chatroom.className).toContain('min-[1120px]:w-[136px]');
    expect(chatroom.className).toContain('h-8');
  });

  it('marks the machine segment pressed when machine is active', () => {
    renderChrome('machine');

    const [chatroom, machine] = segments();
    expect(chatroom).toHaveAttribute('aria-pressed', 'false');
    expect(machine).toHaveAttribute('aria-pressed', 'true');
    expect(machine.className).toContain('bg-chatroom-accent');
  });

  it('renders the icon-only Settings button with the label hidden below 1120 px', () => {
    renderChrome('chatroom', false);

    const settings = screen.getByRole('button', { name: 'Settings' });
    expect(settings).toHaveAttribute('aria-pressed', 'false');
    expect(settings.className).toContain('w-8');
    expect(settings.className).toContain('min-[1120px]:w-auto');
    const label = screen.getByText('Settings', { selector: 'span' });
    expect(label.className).toContain('hidden');
    expect(label.className).toContain('min-[1120px]:inline');
  });

  it('marks the Settings button pressed when Settings is open', () => {
    renderChrome('machine', true);

    const settings = screen.getByRole('button', { name: 'Settings' });
    expect(settings).toHaveAttribute('aria-pressed', 'true');
    expect(settings.className).toContain('bg-chatroom-bg-hover');
  });

  it('calls onSelectModule with the clicked segment and onToggleSettings with Settings', () => {
    const { onSelectModule, onToggleSettings } = renderChrome('chatroom');

    fireEvent.click(segments()[1]);
    expect(onSelectModule).toHaveBeenCalledWith('machine');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onToggleSettings).toHaveBeenCalledTimes(1);
  });
});
