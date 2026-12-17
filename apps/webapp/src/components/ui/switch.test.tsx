import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { Switch } from './switch';

describe('Switch', () => {
  it('toggles on click', async () => {
    const user = userEvent.setup();
    render(<Switch aria-label="Notifications" />);
    const sw = screen.getByRole('switch', { name: 'Notifications' });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    expect(sw).toBeChecked();
  });

  it('keeps the thumb visible on the track in both states', () => {
    render(<Switch aria-label="Notifications" />);
    const thumb = document.querySelector('[data-slot="switch-thumb"]');
    expect(thumb).toHaveClass('bg-chatroom-text-muted', 'data-checked:bg-chatroom-bg-primary');
  });
});
