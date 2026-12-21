// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MachineLauncher } from './MachineLauncher';
import { SHELL_COPY } from '../../shared/shell-contract';

afterEach(() => {
  cleanup();
});

function renderLauncher(onOpenDaemonUi = vi.fn()) {
  render(<MachineLauncher daemonUrl="http://127.0.0.1:18765" onOpenDaemonUi={onOpenDaemonUi} />);
  return { onOpenDaemonUi };
}

describe('MachineLauncher', () => {
  it('renders the Machine heading and exactly one daemon local web UI entry', () => {
    renderLauncher();

    expect(screen.getByRole('heading', { name: 'Machine' })).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.launcherDescription)).toBeInTheDocument();
    const entries = screen.getAllByRole('button');
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry).toHaveTextContent(SHELL_COPY.daemonEntryTitle);
    expect(entry).toHaveTextContent('http://127.0.0.1:18765');
    expect(entry).toHaveTextContent(SHELL_COPY.daemonEntryDescription);
  });

  it('sizes the entry as a full-width bounded card', () => {
    renderLauncher();

    const entry = screen.getByRole('button');
    expect(entry.className).toContain('min-h-[88px]');
    expect(entry.className).toContain('w-full');
    expect(entry.className).toContain('border-2');
    expect(entry.className).toContain('p-4');
  });

  it('calls onOpenDaemonUi once when the entry is activated', () => {
    const { onOpenDaemonUi } = renderLauncher();

    fireEvent.click(screen.getByRole('button'));

    expect(onOpenDaemonUi).toHaveBeenCalledTimes(1);
  });

  it('renders a native type=button entry so Enter and Space activate it', () => {
    renderLauncher();

    const entry = screen.getByRole('button');
    expect(entry.tagName).toBe('BUTTON');
    expect(entry).toHaveAttribute('type', 'button');
  });
});
