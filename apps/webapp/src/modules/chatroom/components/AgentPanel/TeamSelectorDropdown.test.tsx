import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { TeamSelectorDropdown } from './TeamSelectorDropdown';
import type { TeamConfigEntry } from '../../hooks/use-team-configs';

// jsdom has no matchMedia. Report a desktop viewport so the picker uses a popover.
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

const TEAMS: readonly TeamConfigEntry[] = [
  { id: 'duo', name: 'Duo', description: '', roles: ['planner', 'builder'], entryPoint: 'planner' },
  { id: 'solo', name: 'Solo', description: '', roles: ['solo'], entryPoint: 'solo' },
  {
    id: 'trio-v2',
    name: 'Trio v2',
    description: '',
    roles: ['coordinator', 'prime', 'refine'],
    entryPoint: 'coordinator',
  },
];

describe('TeamSelectorDropdown', () => {
  it('marks no team and keeps every option clickable when the room has no assignment', async () => {
    const onTeamChange = vi.fn();
    render(
      <TeamSelectorDropdown
        teamName="Select team"
        teamId={undefined}
        teams={TEAMS}
        onTeamChange={onTeamChange}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Select team' }));

    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(TEAMS.length);
    for (const option of options) {
      expect(option).toHaveAttribute('aria-selected', 'false');
    }
    expect(document.querySelector('.lucide-check')).toBeNull();

    await userEvent.click(screen.getByRole('option', { name: /Trio v2/ }));
    expect(onTeamChange).toHaveBeenCalledTimes(1);
    expect(onTeamChange).toHaveBeenCalledWith(TEAMS[2]);
  });

  it('shows Trio for an existing Trio room and marks no option selected', async () => {
    const onTeamChange = vi.fn();
    render(
      <TeamSelectorDropdown
        teamName="Trio"
        teamId="trio"
        teams={TEAMS}
        onTeamChange={onTeamChange}
      />
    );

    expect(screen.getByRole('button', { name: 'Trio' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Trio' }));

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    for (const option of options) {
      expect(option).toHaveAttribute('aria-selected', 'false');
      expect(option.querySelector('.text-\\[10px\\].font-bold')?.textContent).not.toBe('Trio');
    }
    expect(screen.getByRole('option', { name: /Duo/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Solo/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Trio v2/ })).toBeInTheDocument();
    expect(document.querySelector('.lucide-check')).toBeNull();

    await userEvent.click(screen.getByRole('option', { name: /Trio v2/ }));
    expect(onTeamChange).toHaveBeenCalledTimes(1);
    expect(onTeamChange).toHaveBeenCalledWith(TEAMS[2]);
  });

  it('marks only the assigned team and swallows a click on it', async () => {
    const onTeamChange = vi.fn();
    render(
      <TeamSelectorDropdown teamName="Duo" teamId="duo" teams={TEAMS} onTeamChange={onTeamChange} />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Duo' }));

    const assigned = await screen.findByRole('option', { name: /Duo/ });
    expect(assigned).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /Trio v2/ })).toHaveAttribute(
      'aria-selected',
      'false'
    );
    expect(document.querySelectorAll('.lucide-check')).toHaveLength(1);

    await userEvent.click(assigned);
    expect(onTeamChange).not.toHaveBeenCalled();
  });
});
