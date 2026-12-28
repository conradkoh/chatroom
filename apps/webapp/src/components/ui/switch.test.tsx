import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Switch } from './switch';

describe('Switch', () => {
  it('keeps the thumb visible on the track in both states', () => {
    render(<Switch aria-label="Notifications" />);
    const thumb = document.querySelector('[data-slot="switch-thumb"]');
    expect(thumb).toHaveClass('bg-chatroom-text-muted', 'data-checked:bg-chatroom-bg-primary');
  });
});
