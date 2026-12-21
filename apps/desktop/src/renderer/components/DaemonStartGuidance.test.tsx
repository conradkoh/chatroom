// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonStartGuidance } from './DaemonStartGuidance';
import { SHELL_COPY } from '../../shared/shell-contract';

const writeText = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('DaemonStartGuidance', () => {
  it('shows the daemon start command and the guidance sentence', () => {
    render(<DaemonStartGuidance />);

    const code = screen.getByText('chatroom machine daemon start');
    expect(code.tagName).toBe('CODE');
    expect(code.className).toContain('select-all');
    expect(screen.getByText(SHELL_COPY.daemonGuidance)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SHELL_COPY.copyCommand })).toBeInTheDocument();
  });

  it('shows Copied for 2000 ms after a successful copy, then returns to Copy command', async () => {
    writeText.mockResolvedValue(undefined);
    render(<DaemonStartGuidance />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.copyCommand }));
    });

    expect(writeText).toHaveBeenCalledWith('chatroom machine daemon start');
    expect(screen.getByRole('button', { name: SHELL_COPY.copied })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByRole('button', { name: SHELL_COPY.copied })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('button', { name: SHELL_COPY.copyCommand })).toBeInTheDocument();
  });

  it('shows a persistent Copy failed. alert after a rejected copy and clears it on the next success', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<DaemonStartGuidance />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.copyCommand }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent(SHELL_COPY.copyFailed);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(SHELL_COPY.copyFailed);

    writeText.mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.copyCommand }));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: SHELL_COPY.copied })).toBeInTheDocument();
  });
});
