import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChatroomDashboardLoadingShell } from './ChatroomDashboardLoadingShell';

describe('ChatroomDashboardLoadingShell', () => {
  it('renders the chatroom frame instead of a blank page', () => {
    render(<ChatroomDashboardLoadingShell />);

    const shell = screen.getByTestId('chatroom-loading-shell');
    expect(shell).toHaveAttribute('aria-busy', 'true');
    expect(shell).toHaveClass('chatroom-root');
    expect(shell.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it('announces the wait and keeps the activity bar frame', () => {
    render(<ChatroomDashboardLoadingShell />);

    expect(screen.getByRole('status', { name: 'Opening chatroom' })).toBeInTheDocument();
    expect(screen.getByText('Opening chatroom…')).toBeInTheDocument();
    expect(screen.getByTestId('chatroom-loading-activity-bar')).toBeInTheDocument();
  });
});
