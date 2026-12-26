// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { LoadingPanel } from './LoadingPanel';

afterEach(() => {
  cleanup();
});

describe('LoadingPanel', () => {
  it('renders the chatroom loading status with the label, ellipsis line, URL and spinner', () => {
    const { container } = render(
      <LoadingPanel label="Loading chatroom web app" targetUrl="http://localhost:3000" />
    );

    const status = screen.getByRole('status', { name: 'Loading chatroom web app' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading chatroom web app…')).toBeInTheDocument();
    expect(screen.getByText('http://localhost:3000')).toBeInTheDocument();
    const icon = container.querySelector('svg');
    expect(icon?.getAttribute('class')).toContain('animate-spin');
    expect(icon?.getAttribute('class')).toContain('motion-reduce:animate-none');
  });

  it('renders the daemon loading status with its target URL', () => {
    render(<LoadingPanel label="Loading daemon local web UI" targetUrl="http://127.0.0.1:18765" />);

    expect(screen.getByRole('status', { name: 'Loading daemon local web UI' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.getByText('Loading daemon local web UI…')).toBeInTheDocument();
    expect(screen.getByText('http://127.0.0.1:18765')).toBeInTheDocument();
  });
});
