import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutRoomsEmptyState } from './BreakoutRoomsEmptyState';
import { BreakoutRoomsLoadError } from './BreakoutRoomsLoadError';
import { BreakoutRoomsLoadingState } from './BreakoutRoomsLoadingState';

describe('BreakoutRoomsLoadingState', () => {
  it('renders three labelled skeleton rows in a busy region', () => {
    render(<BreakoutRoomsLoadingState />);
    const list = screen.getByLabelText('Loading breakout rooms');
    expect(list).toHaveAttribute('aria-busy', 'true');
    expect(list.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
  });
});

describe('BreakoutRoomsEmptyState', () => {
  it('renders the exact copy and calls onCreate', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(<BreakoutRoomsEmptyState onCreate={onCreate} disabled={false} />);

    expect(screen.getByText('No breakout rooms yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Breakout rooms run separate work in their own container, with their own workspace, conversation and team. Create one to work in parallel.'
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New breakout room' }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('disables the create action while availability blocks it', () => {
    render(<BreakoutRoomsEmptyState onCreate={vi.fn()} disabled />);
    expect(screen.getByRole('button', { name: 'New breakout room' })).toBeDisabled();
  });
});

describe('BreakoutRoomsLoadError', () => {
  it('renders an alert with the exact copy and a retry action', () => {
    render(<BreakoutRoomsLoadError />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load breakout rooms');
    expect(alert).toHaveTextContent('Check your connection and try again.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
