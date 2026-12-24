// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LogEmptyState } from './LogEmptyState';

afterEach(() => {
  cleanup();
});

describe('LogEmptyState', () => {
  it('asks for a chatroom when none is selected', () => {
    render(<LogEmptyState hasChatroom={false} />);

    expect(screen.getByText('Select a chatroom to view logs')).toBeTruthy();
    expect(screen.queryByText('No logs in this time range')).toBeNull();
    expect(screen.queryByText('Start an agent session to see output here')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the unfiltered empty state with the agent hint', () => {
    render(<LogEmptyState hasChatroom />);

    expect(screen.getByText('No logs in this time range')).toBeTruthy();
    expect(screen.getByText('Start an agent session to see output here')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the active role filter and a clear button without the agent hint', () => {
    const onClearRole = vi.fn();
    render(<LogEmptyState hasChatroom role="old-role" onClearRole={onClearRole} />);

    expect(screen.getByText('No logs in this time range')).toBeTruthy();
    expect(screen.queryByText('Start an agent session to see output here')).toBeNull();
    expect(screen.getByText(/Role/).parentElement?.textContent).toContain('old-role');
    expect(screen.queryByRole('button', { name: 'Clear harness filter' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear role filter' }));
    expect(onClearRole).toHaveBeenCalledTimes(1);
  });

  it('shows the active harness filter and a clear button without the agent hint', () => {
    const onClearHarness = vi.fn();
    render(<LogEmptyState hasChatroom harness="opencode" onClearHarness={onClearHarness} />);

    expect(screen.queryByText('Start an agent session to see output here')).toBeNull();
    expect(screen.getByText(/Harness/).parentElement?.textContent).toContain('opencode');
    expect(screen.queryByRole('button', { name: 'Clear role filter' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear harness filter' }));
    expect(onClearHarness).toHaveBeenCalledTimes(1);
  });

  it('shows both active filters and both clear buttons in one line', () => {
    const onClearRole = vi.fn();
    const onClearHarness = vi.fn();
    render(
      <LogEmptyState
        hasChatroom
        role="old-role"
        harness="opencode"
        onClearRole={onClearRole}
        onClearHarness={onClearHarness}
      />
    );

    const filterLine = screen.getByText(/Role/).parentElement?.textContent ?? '';
    expect(filterLine).toContain('Role');
    expect(filterLine).toContain('old-role');
    expect(filterLine).toContain(' · ');
    expect(filterLine).toContain('Harness');
    expect(filterLine).toContain('opencode');

    fireEvent.click(screen.getByRole('button', { name: 'Clear role filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear harness filter' }));
    expect(onClearRole).toHaveBeenCalledTimes(1);
    expect(onClearHarness).toHaveBeenCalledTimes(1);
  });
});
