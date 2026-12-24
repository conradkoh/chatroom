// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LogFiltersBar } from './LogFiltersBar';

afterEach(() => {
  cleanup();
});

const baseProps = {
  chatrooms: [{ id: 'room-a', displayName: 'Room A' }],
  roles: ['prime'],
  harnesses: ['opencode'],
  values: { chatroomId: 'room-a', timeRange: '1h' as const },
  onChange: vi.fn(),
};

describe('LogFiltersBar', () => {
  it('keeps the item order Time, Chatroom, Role, Harness when no notice is shown', () => {
    const { container } = render(<LogFiltersBar {...baseProps} dimensionsStatus="ready" />);

    expect(container.firstElementChild?.className).toContain('min-w-0');
    expect(screen.getAllByText(/^(Time|Chatroom|Role|Harness)$/).map((el) => el.textContent)).toEqual(
      ['Time', 'Chatroom', 'Role', 'Harness']
    );
  });

  it.each(['idle', 'pending', 'ready'] as const)(
    'hides the choice failure notice while dimensions are %s',
    (status) => {
      render(<LogFiltersBar {...baseProps} dimensionsStatus={status} />);

      expect(screen.queryByText('Filter choices did not refresh')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    }
  );

  it('renders the choice failure notice as the last item when dimensions fail', () => {
    render(<LogFiltersBar {...baseProps} dimensionsStatus="failed" />);

    const notice = screen.getByRole('status');
    expect(notice.textContent).toBe('Filter choices did not refresh');
    expect(notice.getAttribute('title')).toBe(
      'Change the chatroom or time range to load the choices again'
    );
    const icon = notice.querySelector('svg');
    expect(icon?.getAttribute('class')).toContain('text-chatroom-status-warning');

    const harnessLabel = screen.getByText('Harness');
    expect(
      harnessLabel.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
