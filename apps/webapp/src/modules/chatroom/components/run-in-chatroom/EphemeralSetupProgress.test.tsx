/**
 * EphemeralSetupProgress — the six slice 4 steps and the failure surface.
 */

import { render, screen } from '@testing-library/react';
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
    _id: 'request-1',
    _creationTime: 1,
    userId: 'user-1',
    idempotencyKey: 'key-1',
    status: 'running',
    steps: [
      step('claim-host', 'succeeded'),
      step('prepare-image', 'running'),
      step('deliver-credentials', 'pending'),
      step('create-machine', 'pending'),
      step('open-channel', 'pending'),
      step('register-daemon', 'pending'),
    ],
    attemptCount: 1,
    queueDeadline: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as EphemeralStartRecord;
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
  it('renders the six steps in backend order with their labels', () => {
    renderProgress({ record: record() });

    const rows = screen.getAllByTestId(/^run-step-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'run-step-claim-host',
      'run-step-prepare-image',
      'run-step-deliver-credentials',
      'run-step-create-machine',
      'run-step-open-channel',
      'run-step-register-daemon',
    ]);
    for (const id of [
      'claim-host',
      'prepare-image',
      'deliver-credentials',
      'create-machine',
      'open-channel',
      'register-daemon',
    ] as const) {
      expect(screen.getByTestId(`run-step-${id}`)).toHaveTextContent(STEP_LABELS[id]);
    }
  });

  it('shows six pending steps before the record arrives', () => {
    renderProgress({ record: null });

    for (const id of [
      'claim-host',
      'prepare-image',
      'deliver-credentials',
      'create-machine',
      'open-channel',
      'register-daemon',
    ] as const) {
      expect(screen.getByTestId(`run-step-${id}`)).toHaveAttribute('data-state', 'pending');
      expect(screen.getByTestId(`run-step-${id}`)).toHaveTextContent('Pending');
    }
  });

  it('maps each step state to its word', () => {
    renderProgress({
      record: record({
        steps: [
          step('claim-host', 'succeeded'),
          step('prepare-image', 'running'),
          step('deliver-credentials', 'failed'),
          step('create-machine', 'skipped'),
          step('open-channel', 'pending'),
          step('register-daemon', 'pending'),
        ],
      }),
    });

    expect(screen.getByTestId('run-step-claim-host')).toHaveTextContent('Done');
    expect(screen.getByTestId('run-step-prepare-image')).toHaveTextContent('In progress');
    expect(screen.getByTestId('run-step-deliver-credentials')).toHaveTextContent('Failed');
    expect(screen.getByTestId('run-step-create-machine')).toHaveTextContent('Skipped');
    expect(screen.getByTestId('run-step-open-channel')).toHaveTextContent('Pending');
  });

  it('never marks a pending step done before the record says succeeded', () => {
    renderProgress({
      record: record({
        status: 'queued',
        steps: [
          step('claim-host', 'pending'),
          step('prepare-image', 'pending'),
          step('deliver-credentials', 'pending'),
          step('create-machine', 'pending'),
          step('open-channel', 'pending'),
          step('register-daemon', 'pending'),
        ],
      }),
    });

    const row = screen.getByTestId('run-step-prepare-image');
    expect(row).toHaveAttribute('data-state', 'pending');
    expect(row).not.toHaveTextContent('Done');
  });

  it('renders a failed record with its category, message and failed step', () => {
    renderProgress({
      record: record({
        status: 'failed',
        errorCategory: 'docker-unavailable',
        failedStep: 'prepare-image',
        errorMessage: 'The host cannot reach Docker. Check Docker on the host, then try again.',
      }),
    });

    const failure = screen.getByTestId('run-setup-failure');
    expect(failure).toHaveAttribute('data-category', 'docker-unavailable');
    expect(failure).toHaveTextContent('Docker unavailable');
    expect(failure).toHaveTextContent(
      'The host cannot reach Docker. Check Docker on the host, then try again.'
    );
    expect(screen.getByTestId('run-failed-step')).toHaveTextContent('Failed at Prepare the image');
  });

  it('renders no failed-step line when the category has none', () => {
    renderProgress({
      record: record({
        status: 'failed',
        errorCategory: 'workspace-copy-failed',
        errorMessage: 'The workspace could not be copied to the machine. Try again.',
      }),
    });

    expect(screen.queryByTestId('run-failed-step')).not.toBeInTheDocument();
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
});
