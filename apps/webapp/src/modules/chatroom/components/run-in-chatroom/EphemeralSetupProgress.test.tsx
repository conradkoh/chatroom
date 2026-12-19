/**
 * EphemeralSetupProgress — the three host-only steps and the failure surface.
 */

import { render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralStartRecord } from '@workspace/backend/src/domain/usecase/ephemeral-start/request';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { EphemeralSetupProgress } from './EphemeralSetupProgress';
import { STEP_LABELS } from './runInChatroomCopy';

type Step = EphemeralStartRecord['steps'][number];

function step(id: Step['id'], state: Step['state']): Step {
  return { id, state };
}

function record(overrides: Partial<EphemeralStartRecord> = {}): EphemeralStartRecord {
  return {
    _id: 'request-1' as Id<'chatroom_ephemeralStartRequests'>,
    _creationTime: 1,
    userId: 'user-1' as Id<'users'>,
    idempotencyKey: 'key-1',
    status: 'running',
    steps: [
      step('claim-host', 'succeeded'),
      step('copy-workspace', 'running'),
      step('register-workspace', 'pending'),
    ],
    attemptCount: 1,
    queueDeadline: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderProgress(input: Partial<ComponentProps<typeof EphemeralSetupProgress>> = {}) {
  return render(
    <EphemeralSetupProgress
      record={null}
      onClose={vi.fn()}
      onRetry={vi.fn()}
      retrying={false}
      {...input}
    />
  );
}

describe('EphemeralSetupProgress', () => {
  it('renders the three steps in backend order with their labels', () => {
    renderProgress({ record: record() });

    const rows = screen.getAllByTestId(/^run-step-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'run-step-claim-host',
      'run-step-copy-workspace',
      'run-step-register-workspace',
    ]);
    for (const id of ['claim-host', 'copy-workspace', 'register-workspace'] as const) {
      expect(screen.getByTestId(`run-step-${id}`)).toHaveTextContent(STEP_LABELS[id]);
    }
  });

  it('shows three pending steps before the record arrives', () => {
    renderProgress({ record: null });

    for (const id of ['claim-host', 'copy-workspace', 'register-workspace'] as const) {
      expect(screen.getByTestId(`run-step-${id}`)).toHaveAttribute('data-state', 'pending');
      expect(screen.getByTestId(`run-step-${id}`)).toHaveTextContent('Pending');
    }
  });

  it('maps each step state to its word', () => {
    renderProgress({
      record: record({
        steps: [
          step('claim-host', 'succeeded'),
          step('copy-workspace', 'failed'),
          step('register-workspace', 'skipped'),
        ],
      }),
    });

    expect(screen.getByTestId('run-step-claim-host')).toHaveTextContent('Done');
    expect(screen.getByTestId('run-step-copy-workspace')).toHaveTextContent('Failed');
    expect(screen.getByTestId('run-step-register-workspace')).toHaveTextContent('Skipped');
  });

  it('never marks a pending step done before the record says succeeded', () => {
    renderProgress({
      record: record({
        status: 'queued',
        steps: [
          step('claim-host', 'pending'),
          step('copy-workspace', 'pending'),
          step('register-workspace', 'pending'),
        ],
      }),
    });

    const row = screen.getByTestId('run-step-copy-workspace');
    expect(row).toHaveAttribute('data-state', 'pending');
    expect(row).not.toHaveTextContent('Done');
  });

  it('renders a failed record with its category, message and failed step', () => {
    renderProgress({
      record: record({
        status: 'failed',
        errorCategory: 'host-lost',
        failedStep: 'copy-workspace',
        errorMessage: 'The host stopped responding during setup. Try again.',
      }),
    });

    const failure = screen.getByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'host-lost');
    expect(failure).toHaveTextContent('Host lost');
    expect(failure).toHaveTextContent('The host stopped responding during setup. Try again.');
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Copy the workspace');
  });

  it('renders a workspace failure with its category and no failed-step line', () => {
    renderProgress({
      record: record({
        status: 'failed',
        errorCategory: 'workspace-register-failed',
        errorMessage: 'The copied workspace could not be registered. Try again.',
      }),
    });

    const failure = screen.getByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'workspace-register-failed');
    expect(failure).toHaveTextContent('Workspace registration failed');
    expect(screen.queryByTestId('run-failed-step')).not.toBeInTheDocument();
  });

  it('keeps retired stored categories and steps behind fixed fallback copy', () => {
    renderProgress({
      record: record({
        status: 'failed',
        steps: [step('prepare-image', 'failed'), step('register-daemon', 'skipped')],
        errorCategory: 'docker-unavailable',
        failedStep: 'prepare-image',
        errorMessage: 'Legacy setup failed.',
      }),
    });

    const failure = screen.getByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'docker-unavailable');
    expect(failure).toHaveTextContent('Setup failed');
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Unknown setup step');
    expect(screen.queryByText(/prepare-image/)).not.toBeInTheDocument();
    expect(screen.queryByText(/register-daemon/)).not.toBeInTheDocument();
  });

  it('offers Try again only on a failed or timed-out record', () => {
    const { rerender } = renderProgress({ record: record({ status: 'running' }) });
    expect(screen.queryByTestId('run-retry')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    rerender(
      <EphemeralSetupProgress
        record={record({ status: 'timed_out', errorCategory: 'setup-timeout' })}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        retrying={false}
      />
    );
    expect(screen.getByTestId('run-retry')).toHaveTextContent('Try again');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('keeps the dialog Close and Try again copy after the shared extraction', () => {
    renderProgress({ record: record({ status: 'failed', errorCategory: 'host-lost' }) });

    expect(screen.getByRole('button', { name: 'Close' })).toHaveTextContent('Close');
    expect(screen.getByTestId('run-retry')).toHaveTextContent('Try again');
  });
});
