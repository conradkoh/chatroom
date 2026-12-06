import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AgentStatusRow } from './AgentStatusRow';

describe('AgentStatusRow', () => {
  it('keeps the coordinator role name on the primary text token', () => {
    render(<AgentStatusRow role="coordinator" variant="working" />);

    const label = screen.getByText('coordinator');
    expect(label).toHaveClass('text-chatroom-text-primary');
    expect(label).not.toHaveClass('text-chatroom-status-coordination');
  });
});
