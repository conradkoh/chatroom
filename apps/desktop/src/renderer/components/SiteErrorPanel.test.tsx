// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SiteErrorPanel } from './SiteErrorPanel';
import { SHELL_COPY } from '../../shared/shell-contract';

afterEach(() => {
  cleanup();
});

describe('SiteErrorPanel', () => {
  it('renders the chatroom title, target URL, error line and both actions', () => {
    const onRetry = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <SiteErrorPanel
        variant="chatroom"
        targetUrl="http://localhost:3000"
        error={{ code: -102, description: 'ERR_CONNECTION_REFUSED' }}
        onRetry={onRetry}
        onOpenSettings={onOpenSettings}
      />
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Chatroom web app is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.targetUrlLabel)).toBeInTheDocument();
    expect(screen.getByText('http://localhost:3000')).toBeInTheDocument();
    expect(screen.getByText('ERR_CONNECTION_REFUSED (-102)')).toBeInTheDocument();
    expect(screen.queryByText('Start the daemon')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.openSettings }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('hides the error line when no error is present', () => {
    render(
      <SiteErrorPanel
        variant="chatroom"
        targetUrl="http://localhost:3000"
        error={null}
        onRetry={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    expect(screen.queryByText('ERR_CONNECTION_REFUSED (-102)')).not.toBeInTheDocument();
    expect(screen.getByText('http://localhost:3000')).toBeInTheDocument();
  });

  it('renders the machine title, target URL and the daemon guidance block', () => {
    render(
      <SiteErrorPanel
        variant="machine"
        targetUrl="http://127.0.0.1:18765"
        error={{ code: -102, description: 'ERR_CONNECTION_REFUSED' }}
        onRetry={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    expect(
      screen.getByRole('heading', { name: 'Daemon local web UI is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getByText('http://127.0.0.1:18765')).toBeInTheDocument();
    expect(screen.getByText('Start the daemon')).toBeInTheDocument();
    expect(screen.getByText('chatroom machine daemon start')).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.daemonGuidance)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SHELL_COPY.copyCommand })).toBeInTheDocument();
  });
});
