import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BreakoutComposerNotice } from './BreakoutComposerNotice';

describe('BreakoutComposerNotice', () => {
  it('renders the retired copy', () => {
    render(<BreakoutComposerNotice reason="retired" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'This room is retired and read-only. Its history is kept.'
    );
  });

  it('renders the archived parent copy', () => {
    render(<BreakoutComposerNotice reason="parent_archived" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The parent chatroom is archived. This room is read-only.'
    );
  });

  it('renders the offline copy with the machine name', () => {
    render(<BreakoutComposerNotice reason="machine_offline" machineName="laptop-m2" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'laptop-m2 is offline. Messages can be sent when it reconnects.'
    );
  });

  it('renders the offline copy without a machine name', () => {
    render(<BreakoutComposerNotice reason="machine_offline" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'This machine is offline. Messages can be sent when it reconnects.'
    );
  });

  it('renders the starting copy', () => {
    render(<BreakoutComposerNotice reason="starting" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'This room is starting. You can send messages once it is running.'
    );
  });
});
