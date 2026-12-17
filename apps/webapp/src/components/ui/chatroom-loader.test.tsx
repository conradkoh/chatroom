import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChatroomLoader, PageLoader } from './chatroom-loader';

describe('ChatroomLoader', () => {
  it('announces the status region and draws four squares', () => {
    const { container } = render(<ChatroomLoader label="Loading template" />);

    expect(screen.getByRole('status', { name: 'Loading template' })).toBeInTheDocument();
    expect(container.querySelectorAll('.chatroom-loader-square')).toHaveLength(4);
  });

  it('sizes each square from the size prop', () => {
    const { container } = render(<ChatroomLoader size="xl" />);

    expect(container.querySelector('.chatroom-loader-square')).toHaveClass('h-4', 'w-4');
  });
});

describe('PageLoader', () => {
  it('shows the default message beside the loading status', () => {
    render(<PageLoader />);

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('replaces the message when the caller passes one', () => {
    render(<PageLoader message="Loading chatroom..." />);

    expect(screen.getByText('Loading chatroom...')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
  });
});
