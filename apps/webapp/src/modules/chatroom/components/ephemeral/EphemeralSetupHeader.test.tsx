/**
 * EphemeralSetupHeader — the non-blocking setup progress header.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { initialSteps } from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralSetupProgress } from '@workspace/backend/src/domain/usecase/ephemeral-start/setup-progress';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralSetupHeader } from './EphemeralSetupHeader';

const { mockRetrySetup, mockQueryState } = vi.hoisted(() => ({
  mockRetrySetup: vi.fn(async (): Promise<void> => undefined),
  mockQueryState: {
    value: undefined as EphemeralSetupProgress | null | undefined,
    error: null as Error | null,
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: { retryEphemeralChatroom: { name: 'retryEphemeralChatroom' } },
    ephemeralStarts: { getForChatroom: { name: 'getForChatroom' } },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: { name: string }) => {
    if (ref.name !== 'getForChatroom') return undefined;
    if (mockQueryState.error) throw mockQueryState.error;
    return mockQueryState.value;
  },
  useSessionMutation: (ref: { name: string }) =>
    ref.name === 'retryEphemeralChatroom' ? mockRetrySetup : vi.fn(),
}));

const CHILD_ID = 'child-1' as Id<'chatroom_rooms'>;

function progress(overrides: Partial<EphemeralSetupProgress> = {}): EphemeralSetupProgress {
  const completed = overrides.completed ?? false;
  return {
    phase: 'preparing',
    completed,
    archived: completed,
    steps: initialSteps(),
    ...overrides,
  };
}

function renderHeader() {
  return render(<EphemeralSetupHeader chatroomId={CHILD_ID} />);
}

function header() {
  return screen.getByTestId('ephemeral-setup-header');
}

function innerWrapper(): HTMLElement {
  const inner = header().firstElementChild;
  if (!(inner instanceof HTMLElement)) throw new Error('missing header inner wrapper');
  return inner;
}

function expectNoRowClass(root: HTMLElement) {
  const elements = [root, ...Array.from(root.querySelectorAll('[class]'))];
  for (const element of elements) {
    const className = element.getAttribute('class') ?? '';
    expect(className, element.getAttribute('data-testid') ?? element.tagName).not.toMatch(
      /\bflex-row\b/
    );
  }
}

function failedProgress(overrides: Partial<EphemeralSetupProgress> = {}): EphemeralSetupProgress {
  return progress({
    phase: 'failed',
    steps: [
      { id: 'claim-host', state: 'succeeded' },
      { id: 'copy-workspace', state: 'failed' },
      { id: 'register-workspace', state: 'pending' },
    ],
    errorCategory: 'workspace-copy-failed',
    errorMessage: 'The copied workspace could not be copied. Try again.',
    failedStep: 'copy-workspace',
    ...overrides,
  });
}

describe('EphemeralSetupHeader', () => {
  beforeEach(() => {
    mockQueryState.value = progress();
    mockQueryState.error = null;
    mockRetrySetup.mockReset();
    mockRetrySetup.mockResolvedValue(undefined);
  });

  it('matches the preparing target markup', () => {
    mockQueryState.value = progress({ phase: 'preparing' });

    renderHeader();

    expect(screen.getByTestId('ephemeral-setup-header')).toMatchInlineSnapshot(`
      <section
        class="shrink-0 max-h-[50%] overflow-y-auto overscroll-contain border-b-2 border-chatroom-border bg-chatroom-bg-surface @container"
        data-phase="preparing"
        data-testid="ephemeral-setup-header"
      >
        <div
          class="flex flex-col gap-1 px-3 py-2 @lg:px-4 @lg:py-3"
        >
          <div
            class="flex min-w-0 items-center gap-1.5"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-loader-circle shrink-0 animate-spin text-chatroom-status-info"
              fill="none"
              height="12"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="12"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M21 12a9 9 0 1 1-6.219-8.56"
              />
            </svg>
            <div
              class="min-w-0"
            >
              <h2
                class="text-[11px] leading-4 font-bold uppercase tracking-wide text-chatroom-text-primary @lg:text-xs @lg:leading-4"
              >
                Setting up a new chatroom
              </h2>
              <p
                class="text-[10px] leading-3 text-chatroom-text-muted @lg:text-[11px] @lg:leading-4"
              >
                This takes a few minutes.
              </p>
            </div>
          </div>
          <div
            class="flex min-w-0 flex-1 flex-col gap-1 @lg:gap-2"
          >
            <ol
              class="flex flex-col"
              data-testid="run-steps"
            >
              <li
                class="flex min-h-5 flex-1 items-center gap-2"
                data-state="pending"
                data-testid="run-step-claim-host"
              >
                <svg
                  aria-hidden="true"
                  class="lucide lucide-square shrink-0 text-chatroom-text-muted"
                  fill="none"
                  height="12"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  viewBox="0 0 24 24"
                  width="12"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <rect
                    height="18"
                    rx="2"
                    width="18"
                    x="3"
                    y="3"
                  />
                </svg>
                <span
                  class="min-w-0 flex-1 text-[10px] leading-3 text-chatroom-text-muted"
                >
                  Claim a host
                </span>
                <span
                  class="shrink-0 text-[9px] leading-3 uppercase tracking-wide text-chatroom-text-muted"
                >
                  Pending
                </span>
              </li>
              <li
                class="flex min-h-5 flex-1 items-center gap-2"
                data-state="pending"
                data-testid="run-step-copy-workspace"
              >
                <svg
                  aria-hidden="true"
                  class="lucide lucide-square shrink-0 text-chatroom-text-muted"
                  fill="none"
                  height="12"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  viewBox="0 0 24 24"
                  width="12"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <rect
                    height="18"
                    rx="2"
                    width="18"
                    x="3"
                    y="3"
                  />
                </svg>
                <span
                  class="min-w-0 flex-1 text-[10px] leading-3 text-chatroom-text-muted"
                >
                  Copy the workspace
                </span>
                <span
                  class="shrink-0 text-[9px] leading-3 uppercase tracking-wide text-chatroom-text-muted"
                >
                  Pending
                </span>
              </li>
              <li
                class="flex min-h-5 flex-1 items-center gap-2"
                data-state="pending"
                data-testid="run-step-register-workspace"
              >
                <svg
                  aria-hidden="true"
                  class="lucide lucide-square shrink-0 text-chatroom-text-muted"
                  fill="none"
                  height="12"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  viewBox="0 0 24 24"
                  width="12"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <rect
                    height="18"
                    rx="2"
                    width="18"
                    x="3"
                    y="3"
                  />
                </svg>
                <span
                  class="min-w-0 flex-1 text-[10px] leading-3 text-chatroom-text-muted"
                >
                  Register the workspace
                </span>
                <span
                  class="shrink-0 text-[9px] leading-3 uppercase tracking-wide text-chatroom-text-muted"
                >
                  Pending
                </span>
              </li>
            </ol>
          </div>
        </div>
      </section>
    `);
  });

  it('renders the heading, subline and three step rows in host order', () => {
    mockQueryState.value = progress({
      phase: 'starting',
      steps: [
        { id: 'claim-host', state: 'succeeded' },
        { id: 'copy-workspace', state: 'running' },
        { id: 'register-workspace', state: 'pending' },
      ],
    });
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'starting');
    expect(screen.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeInTheDocument();
    expect(screen.getByText('This takes a few minutes.')).toBeInTheDocument();
    expect(
      screen.getAllByTestId(/^run-step-/).map((row) => row.getAttribute('data-testid'))
    ).toEqual(['run-step-claim-host', 'run-step-copy-workspace', 'run-step-register-workspace']);
    expect(screen.getByTestId('run-step-claim-host')).toHaveTextContent('Claim a host');
    expect(screen.getByTestId('run-step-claim-host')).toHaveTextContent('Done');
    expect(screen.getByTestId('run-step-copy-workspace')).toHaveTextContent('Copy the workspace');
    expect(screen.getByTestId('run-step-copy-workspace')).toHaveTextContent('In progress');
    expect(screen.getByTestId('run-step-register-workspace')).toHaveTextContent(
      'Register the workspace'
    );
    expect(screen.getByTestId('run-step-register-workspace')).toHaveTextContent('Pending');
    expect(screen.queryByText(/You can close this dialog/)).toBeNull();
  });

  it('renders a neutral loading band with one skeleton and no setup copy while the read resolves', () => {
    mockQueryState.value = undefined;
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'loading');
    expect(header()).toHaveAttribute('aria-busy', 'true');
    const loading = screen.getByTestId('setup-header-loading');
    expect(loading.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Setting up a new chatroom' })).toBeNull();
    expect(screen.queryByText('This takes a few minutes.')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(header()).toMatchInlineSnapshot(`
      <section
        aria-busy="true"
        class="shrink-0 max-h-[50%] overflow-y-auto overscroll-contain border-b-2 border-chatroom-border bg-chatroom-bg-surface @container"
        data-phase="loading"
        data-testid="ephemeral-setup-header"
      >
        <div
          class="flex flex-col gap-1 px-3 py-2 @lg:px-4 @lg:py-3"
        >
          <div
            class="flex min-w-0 items-center gap-1.5"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-loader-circle shrink-0 animate-spin text-chatroom-status-info"
              fill="none"
              height="12"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="12"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M21 12a9 9 0 1 1-6.219-8.56"
              />
            </svg>
          </div>
          <div
            class="flex min-w-0 flex-1 flex-col gap-1 @lg:gap-2"
          >
            <div
              aria-hidden="true"
              class="w-full @lg:max-w-md"
              data-testid="setup-header-loading"
            >
              <div
                class="animate-pulse rounded-none bg-chatroom-text-muted/30 h-5 w-full"
                data-slot="skeleton"
              />
            </div>
          </div>
        </div>
      </section>
    `);
  });

  it('never shows setup copy while pending and unmounts once a ready child resolves', () => {
    mockQueryState.value = undefined;
    const { rerender } = renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'loading');
    expect(screen.queryByText('Setting up a new chatroom')).toBeNull();
    expect(screen.queryByText('This takes a few minutes.')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);

    mockQueryState.value = progress({ phase: 'ready' });
    rerender(<EphemeralSetupHeader chatroomId={CHILD_ID} />);

    expect(screen.queryByTestId('ephemeral-setup-header')).toBeNull();
  });

  it('keeps a retired stored step id behind the fallback label', () => {
    mockQueryState.value = progress({
      phase: 'starting',
      steps: [
        { id: 'claim-host', state: 'succeeded' },
        { id: 'prepare-image', state: 'failed' },
      ],
    });
    renderHeader();

    expect(screen.getByTestId('run-step-prepare-image')).toHaveTextContent('Unknown setup step');
    expect(screen.queryByText(/prepare-image/)).toBeNull();
  });

  it('renders the credential warning while starting and never the raw code', () => {
    mockQueryState.value = progress({ phase: 'starting', credentialWarning: 'gh-missing' });
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'starting');
    const warning = screen.getByTestId('setup-header-credential-warning');
    expect(warning).toHaveTextContent('GitHub CLI is not installed on the host');
    expect(warning).not.toHaveTextContent('gh-missing');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('renders failed with the failure block, failed step line and one Retry setup', () => {
    mockQueryState.value = failedProgress({ credentialWarning: 'gh-missing' });
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'failed');
    const failure = screen.getByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'workspace-copy-failed');
    expect(failure).toHaveTextContent('Workspace copy failed');
    expect(failure).toHaveTextContent('The copied workspace could not be copied. Try again.');
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Copy the workspace');
    expect(screen.queryByTestId('setup-header-credential-warning')).toBeNull();
    expect(screen.queryByText(/gh-missing/)).toBeNull();
    expect(screen.queryByText(/workspace-copy-failed/)).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();
  });

  it('renders failed without a category with its failed step line and Retry setup', () => {
    mockQueryState.value = progress({
      phase: 'failed',
      failedStep: 'claim-host',
      steps: [
        { id: 'claim-host', state: 'failed' },
        { id: 'copy-workspace', state: 'pending' },
        { id: 'register-workspace', state: 'pending' },
      ],
    });
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'failed');
    expect(screen.queryByTestId('run-setup-failure')).toBeNull();
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Claim a host');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();
  });

  it('keeps the header free of dialog semantics and dismiss controls in every state', () => {
    for (const state of [
      progress({ phase: 'preparing' }),
      progress({ phase: 'starting', credentialWarning: 'git-missing' }),
      failedProgress(),
    ]) {
      mockQueryState.value = state;
      const { unmount } = renderHeader();

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.querySelector('[aria-modal="true"]')).toBeNull();
      expect(header()).not.toHaveAttribute('aria-modal');
      expect(header().className).not.toMatch(/\b(fixed|absolute)\b/);
      expect(header().className).not.toMatch(/\bz-\d+\b/);
      expect(screen.queryByRole('button', { name: /close|dismiss|collapse|hide/i })).toBeNull();
      unmount();
    }
  });

  it('hides the header for completed, ready, deleting and delete-failed children', () => {
    for (const state of [
      progress({ completed: true }),
      progress({ phase: 'ready' }),
      progress({ phase: 'deleting' }),
      progress({ phase: 'delete-failed' }),
      null,
    ]) {
      mockQueryState.value = state;
      const { unmount } = renderHeader();

      expect(screen.queryByTestId('ephemeral-setup-header')).toBeNull();
      unmount();
    }
  });

  it('renders the read error as a role alert and remounts the read on Try again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.error = new Error('setup read failed');
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', 'error');
    const error = screen.getByTestId('setup-header-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Could not load setup progress');
    expect(error).toHaveTextContent('Check your connection and try again.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

    mockQueryState.error = null;
    mockQueryState.value = progress({ phase: 'preparing' });
    fireEvent.click(screen.getByTestId('setup-header-try-again'));

    await waitFor(() => expect(header()).toHaveAttribute('data-phase', 'preparing'));
    expect(screen.queryByTestId('setup-header-error')).toBeNull();
    consoleError.mockRestore();
  });

  it('disables Retry setup with a busy state while the mutation runs and unmounts the failure on success', async () => {
    let resolveRetry!: () => void;
    mockRetrySetup.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveRetry = resolve;
      })
    );
    mockQueryState.value = failedProgress();
    const { rerender } = renderHeader();

    const retry = screen.getByRole('button', { name: 'Retry setup' });
    fireEvent.click(retry);

    expect(mockRetrySetup).toHaveBeenCalledWith({ chatroomId: CHILD_ID });
    await waitFor(() => expect(retry).toBeDisabled());
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(retry.querySelector('svg')).toHaveClass('animate-spin');

    mockQueryState.value = progress({
      phase: 'preparing',
      steps: [
        { id: 'claim-host', state: 'pending' },
        { id: 'copy-workspace', state: 'pending' },
        { id: 'register-workspace', state: 'pending' },
      ],
    });
    // The real query re-renders the reader; the mock needs the same push.
    rerender(<EphemeralSetupHeader chatroomId={CHILD_ID} />);
    await act(async () => {
      resolveRetry();
    });

    await waitFor(() => expect(header()).toHaveAttribute('data-phase', 'preparing'));
    expect(screen.queryByTestId('run-setup-failure')).toBeNull();
    expect(screen.queryByTestId('run-failed-step')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry setup' })).toBeNull();
    expect(screen.getByTestId('run-step-claim-host')).toHaveTextContent('Pending');
  });

  it('shows an inline retry error, re-enables the button and clears it on a second click', async () => {
    mockRetrySetup.mockRejectedValueOnce(new Error('conflict'));
    mockQueryState.value = failedProgress();
    renderHeader();

    const retry = screen.getByRole('button', { name: 'Retry setup' });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(screen.getByTestId('setup-header-retry-error')).toHaveTextContent(
        'Could not retry the setup. Try again.'
      )
    );
    expect(screen.getByTestId('setup-header-retry-error')).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(retry).not.toBeDisabled());

    fireEvent.click(retry);

    expect(mockRetrySetup).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByTestId('setup-header-retry-error')).toBeNull());
  });

  it('unmounts the header on a live transition from preparing to ready', () => {
    mockQueryState.value = progress({ phase: 'preparing' });
    const { rerender } = renderHeader();
    expect(header()).toHaveAttribute('data-phase', 'preparing');

    mockQueryState.value = progress({ phase: 'ready' });
    rerender(<EphemeralSetupHeader chatroomId={CHILD_ID} />);

    expect(screen.queryByTestId('ephemeral-setup-header')).toBeNull();
  });

  it.each([
    ['loading', { value: undefined, error: null }],
    ['error', { value: undefined, error: new Error('setup read failed') }],
    ['preparing', { value: progress({ phase: 'preparing' }), error: null }],
    ['starting', { value: progress({ phase: 'starting' }), error: null }],
    ['failed', { value: failedProgress(), error: null }],
  ] as const)('keeps the %s header inner wrapper vertical', (phase, state) => {
    const consoleError =
      state.error === null ? null : vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.value = state.value;
    mockQueryState.error = state.error;
    renderHeader();

    expect(header()).toHaveAttribute('data-phase', phase);
    const inner = innerWrapper();
    expect(inner.className).toContain('flex-col');
    expect(inner.className).not.toMatch(/\bflex-row\b/);
    expect(inner.children[0]?.className).not.toContain('@lg:w-56');
    expectNoRowClass(header());
    consoleError?.mockRestore();
  });

  it.each([
    ['preparing', progress({ phase: 'preparing' })],
    ['starting', progress({ phase: 'starting' })],
    ['failed', failedProgress()],
  ] as const)('keeps the %s step list and step rows vertical', (_phase, state) => {
    mockQueryState.value = state;
    renderHeader();

    const list = screen.getByTestId('run-steps');
    expect(list.className).toContain('flex-col');
    expect(list.className).not.toMatch(/\bflex-row\b/);

    const rows = screen.getAllByTestId(/^run-step-/);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.className).not.toMatch(/\bflex-row\b/);
    }
  });

  it('stacks the failed step line above Retry setup in the failed header', () => {
    mockQueryState.value = failedProgress();
    renderHeader();

    const retry = screen.getByTestId('setup-header-retry');
    const row = retry.parentElement;
    expect(row).not.toBeNull();
    expect(row!.className).toContain('flex-col');
    expect(row!.className).not.toMatch(/\bflex-row\b/);
    expect(row).toContainElement(screen.getByTestId('run-failed-step'));
  });
});
