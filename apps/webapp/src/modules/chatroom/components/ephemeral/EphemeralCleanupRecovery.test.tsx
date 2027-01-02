import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralCleanupRecovery } from './EphemeralCleanupRecovery';
import type { EphemeralChild } from './types';

const { mockRetryCleanup } = vi.hoisted(() => ({
  mockRetryCleanup: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      retryEphemeralCompletionCleanup: { name: 'retryEphemeralCompletionCleanup' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockRetryCleanup,
}));

function child(overrides: Partial<EphemeralChild> = {}): EphemeralChild {
  return {
    chatroomId: 'alpha-id' as EphemeralChild['chatroomId'],
    name: 'Alpha copy',
    type: 'ephemeral',
    phase: 'ready',
    missingParent: false,
    completed: true,
    archived: true,
    cleanupState: 'failed',
    deleteError: 'host-offline',
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    createdAt: 1,
    ...overrides,
  };
}

const failedNew = child({
  chatroomId: 'alpha-id' as EphemeralChild['chatroomId'],
  name: 'Alpha copy',
});
const failedOld = child({
  chatroomId: 'beta-id' as EphemeralChild['chatroomId'],
  name: 'Beta copy',
  deleteError: 'host-lost',
  createdAt: 0,
});

describe('EphemeralCleanupRecovery', () => {
  beforeEach(() => {
    mockRetryCleanup.mockReset();
    mockRetryCleanup.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches the nested density target markup', () => {
    render(<EphemeralCleanupRecovery items={[failedNew]} density="nested" />);

    expect(screen.getByTestId('ephemeral-cleanup-recovery')).toMatchInlineSnapshot(`
      <div
        aria-label="Failed workspace cleanup"
        class="px-3 pb-2 pt-1.5"
        data-density="nested"
        data-testid="ephemeral-cleanup-recovery"
        role="group"
      >
        <p
          class="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-widest text-chatroom-status-warning"
        >
          <svg
            aria-hidden="true"
            class="lucide lucide-triangle-alert"
            fill="none"
            height="10"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
            viewBox="0 0 24 24"
            width="10"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"
            />
            <path
              d="M12 9v4"
            />
            <path
              d="M12 17h.01"
            />
          </svg>
          Workspace cleanup failed
        </p>
        <ul
          class="flex flex-col divide-y divide-chatroom-border"
        >
          <li
            class="py-1.5"
            data-chatroom-id="alpha-id"
            data-testid="ephemeral-cleanup-recovery-item"
          >
            <div
              class="flex min-w-0 items-center gap-1.5"
            >
              <span
                class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary"
                data-testid="ephemeral-cleanup-name"
              >
                Alpha copy
              </span>
              <span
                class="shrink-0 text-[9px] font-bold uppercase tracking-wide text-chatroom-text-muted"
              >
                Completed
              </span>
            </div>
            <p
              class="mt-0.5 text-[10px] leading-snug text-chatroom-text-muted line-clamp-2"
              data-testid="ephemeral-cleanup-reason"
              id="_r_0_"
            >
              The copied workspace was not removed. The host is offline.
            </p>
            <button
              aria-busy="false"
              aria-describedby="_r_0_"
              aria-disabled="false"
              aria-label="Retry workspace cleanup for Alpha copy"
              class="mt-1 inline-flex h-6 items-center justify-center gap-1 border border-chatroom-border px-2 text-[10px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-colors hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover "
              data-testid="ephemeral-cleanup-retry"
              type="button"
            >
              Retry workspace cleanup
            </button>
          </li>
        </ul>
      </div>
    `);
  });

  it('renders one named recovery group with one item per failed completed child', () => {
    render(<EphemeralCleanupRecovery items={[failedNew, failedOld]} density="panel" />);

    const group = screen.getByRole('group', { name: 'Failed workspace cleanup' });
    expect(group).toHaveAttribute('data-density', 'panel');
    expect(group).toHaveTextContent('Workspace cleanup failed');
    const items = screen.getAllByTestId('ephemeral-cleanup-recovery-item');
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.getAttribute('data-chatroom-id'))).toEqual([
      'alpha-id',
      'beta-id',
    ]);
    expect(screen.getAllByTestId('ephemeral-cleanup-name')[0]).toHaveTextContent('Alpha copy');
    expect(screen.getAllByText('Completed')).toHaveLength(2);
    expect(screen.getAllByTestId('ephemeral-cleanup-reason')[0]).toHaveTextContent(
      'The copied workspace was not removed. The host is offline.'
    );
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' })
    ).toBeInTheDocument();
  });

  it('does not render a completed chat as a listing row', () => {
    render(<EphemeralCleanupRecovery items={[failedNew]} density="listing" />);

    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Alpha copy' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' })
    ).toHaveClass('min-h-11');
  });

  it('uses the fallback name for an unnamed completed child', () => {
    const unnamed = child({ name: undefined });
    render(<EphemeralCleanupRecovery items={[unnamed]} density="nested" />);

    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('Ephemeral chatroom');
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for Ephemeral chatroom' })
    ).toBeInTheDocument();
  });

  it.each([
    {
      density: 'nested' as const,
      container: ['px-3', 'pb-2', 'pt-1.5'],
      heading: 'text-[9px]',
      name: 'text-[11px]',
      reason: 'text-[10px]',
      button: 'h-6',
    },
    {
      density: 'panel' as const,
      container: ['px-4', 'pb-3', 'pt-2'],
      heading: 'text-[10px]',
      name: 'text-[13px]',
      reason: 'text-[11px]',
      button: 'h-11',
    },
    {
      density: 'listing' as const,
      container: ['px-3', 'pb-2', 'pt-2'],
      heading: 'text-[10px]',
      name: 'text-xs',
      reason: 'text-xs',
      button: 'min-h-11',
    },
  ])(
    'renders the $density geometry and density tokens',
    ({ density, container, heading, name, reason, button }) => {
      render(<EphemeralCleanupRecovery items={[failedNew]} density={density} />);

      const group = screen.getByTestId('ephemeral-cleanup-recovery');
      expect(group).toHaveAttribute('data-density', density);
      expect(group).toHaveClass(...container);
      expect(screen.getByText('Workspace cleanup failed')).toHaveClass(heading);
      expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveClass(name);
      expect(screen.getByTestId('ephemeral-cleanup-reason')).toHaveClass(reason);
      expect(
        screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' })
      ).toHaveClass(button);
    }
  );

  it('reports a failed retry on that item only and keeps focus on its button', async () => {
    mockRetryCleanup.mockRejectedValueOnce(new Error('offline'));
    render(<EphemeralCleanupRecovery items={[failedNew, failedOld]} density="listing" />);
    const first = screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' });
    first.focus();
    fireEvent.click(first);

    await waitFor(() => {
      expect(screen.getByTestId('ephemeral-cleanup-feedback')).toHaveTextContent(
        'Could not retry the workspace cleanup. Try again.'
      );
    });
    expect(screen.getByTestId('ephemeral-cleanup-feedback')).toHaveAttribute('role', 'alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(first).toHaveFocus();
    expect(mockRetryCleanup).toHaveBeenCalledWith({ chatroomId: 'alpha-id' });
    expect(
      screen.getByRole('button', { name: 'Retry workspace cleanup for Beta copy' })
    ).not.toHaveAttribute('aria-busy', 'true');
  });

  it('marks the retry busy and disabled while the mutation is in flight', async () => {
    let resolveRetry!: () => void;
    mockRetryCleanup.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRetry = resolve;
        })
    );
    render(<EphemeralCleanupRecovery items={[failedNew, failedOld]} density="listing" />);
    const button = screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' });

    fireEvent.click(button);

    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveClass('opacity-50', 'cursor-wait');
    expect(button.querySelector('.animate-spin')).not.toBeNull();

    fireEvent.click(button);
    expect(mockRetryCleanup).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRetry();
    });
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'false'));
    expect(button).not.toHaveClass('cursor-wait');
    expect(button.querySelector('.animate-spin')).toBeNull();
  });

  it('moves focus to the fallback target after an accepted retry', async () => {
    function Harness() {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={ref}>
            Parent row
          </button>
          <EphemeralCleanupRecovery items={[failedNew]} density="nested" fallbackFocus={ref} />
        </>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry workspace cleanup for Alpha copy' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Parent row' })).toHaveFocus());
  });

  it('renders nothing when there are no failed completed children', () => {
    const { container } = render(<EphemeralCleanupRecovery items={[]} density="nested" />);
    expect(container).toBeEmptyDOMElement();
  });
});
