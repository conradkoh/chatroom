import { render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it } from 'vitest';

import type { TaskSyncFailure } from './sync-failure';
import { TaskItem } from './TaskItem';
import type { Task } from './types';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    _id: 'task-1' as Id<'chatroom_tasks'>,
    content: 'Implement the feature',
    status: 'in_progress',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    queuePosition: 1,
    assignedTo: 'builder',
    ...overrides,
  };
}

describe('TaskItem', () => {
  it('shows the latest delivery failure reason', () => {
    render(
      <TaskItem
        task={makeTask({
          status: 'in_progress',
          deliveryFailure: { reason: 'no_agent_config', occurredAt: Date.now() },
        })}
      />
    );

    expect(screen.getByText('Delivery failed: no agent config')).toBeInTheDocument();
  });

  it('renders a paused delivery when automatic redelivery has stopped', () => {
    render(
      <TaskItem
        task={makeTask({
          deliveryFailure: { reason: 'redelivery_exhausted', occurredAt: Date.now() },
        })}
      />
    );

    const paused = screen.getByTitle(
      'Automatic redelivery stopped for this task (repeated failures or a turn without a handoff). Restart the agent to resume.'
    );
    expect(paused).toHaveTextContent('Delivery paused — restart the agent to resume');
    expect(screen.queryByText(/redelivery/i)).not.toBeInTheDocument();
  });

  it('hides the retrying warning on a completed task', () => {
    render(
      <TaskItem
        task={makeTask({
          status: 'completed',
          deliveryFailure: { reason: 'delivery_retrying', occurredAt: Date.now() },
        })}
      />
    );

    expect(
      screen.queryByText('Retrying delivery — something may be wrong')
    ).not.toBeInTheDocument();
  });

  it('still shows other failure reasons on a completed task', () => {
    render(
      <TaskItem
        task={makeTask({
          status: 'completed',
          deliveryFailure: { reason: 'no_agent_config', occurredAt: Date.now() },
        })}
      />
    );

    expect(screen.getByText('Delivery failed: no agent config')).toBeInTheDocument();
  });

  it('renders a retrying warning with its tooltip when delivery keeps failing', () => {
    render(
      <TaskItem
        task={makeTask({
          deliveryFailure: { reason: 'delivery_retrying', occurredAt: Date.now() },
        })}
      />
    );

    const warning = screen.getByTitle(
      'Delivery has failed more than 3 times and is still being retried (up to once a minute). Check the agent and its provider.'
    );
    expect(warning).toHaveTextContent('Retrying delivery — something may be wrong');
  });
});

const SYNC_RETRYING: TaskSyncFailure = {
  state: 'retrying',
  reason: 'send_error',
  error: 'FetchError: Could not reach Convex',
  attempts: 2,
  firstFailureAt: 1000,
  lastAttemptAt: 2000,
};

const SYNC_FAILED: TaskSyncFailure = {
  state: 'failed',
  reason: 'backend_rejected',
  error: 'daemon.taskProjection.apply returned rejected',
  attempts: 1,
  firstFailureAt: 1000,
  lastAttemptAt: 1000,
};

describe('TaskItem sync failure marker', () => {
  it('renders a retrying sync marker with RefreshCw and the warning tone', () => {
    render(<TaskItem task={makeTask({ syncFailure: SYNC_RETRYING })} />);

    const marker = screen.getByTitle(
      'Task status sync retrying — attempt 2. The daemon retries automatically. FetchError: Could not reach Convex'
    );
    expect(marker).toHaveTextContent('Task status sync retrying');
    expect(marker.className).toContain('text-chatroom-status-warning');
    expect(marker.querySelector('.lucide-refresh-cw')).not.toBeNull();
  });

  it('renders a failed sync marker with CloudOff and the error tone', () => {
    render(<TaskItem task={makeTask({ syncFailure: SYNC_FAILED })} />);

    const marker = screen.getByTitle(
      'Task status sync failed — Server rejected the update. daemon.taskProjection.apply returned rejected'
    );
    expect(marker).toHaveTextContent('Task status sync failed');
    expect(marker.className).toContain('text-chatroom-status-error');
    expect(marker.querySelector('.lucide-cloud-off')).not.toBeNull();
  });

  it.each(['pending', 'acknowledged', 'in_progress', 'completed'] as const)(
    'renders both sync states on a %s task',
    (status) => {
      const { rerender } = render(
        <TaskItem isProtected task={makeTask({ status, syncFailure: SYNC_RETRYING })} />
      );
      expect(screen.getByText('Task status sync retrying')).toBeInTheDocument();

      rerender(<TaskItem isProtected task={makeTask({ status, syncFailure: SYNC_FAILED })} />);
      expect(screen.getByText('Task status sync failed')).toBeInTheDocument();
    }
  );

  it('renders no sync marker and no extra wrapper when the record is absent', () => {
    const { container } = render(<TaskItem task={makeTask()} />);

    expect(screen.queryByText(/Task status sync/)).not.toBeInTheDocument();
    expect(container.querySelector('.mt-2')).not.toBeInTheDocument();
  });

  it('renders the sync marker after the delivery marker when both exist', () => {
    render(
      <TaskItem
        task={makeTask({
          deliveryFailure: { reason: 'no_agent_config', occurredAt: 1000 },
          syncFailure: SYNC_FAILED,
        })}
      />
    );

    const delivery = screen.getByText('Delivery failed: no agent config');
    const sync = screen.getByText('Task status sync failed');
    expect(delivery.querySelector('.lucide-circle-alert')).not.toBeNull();
    expect(delivery.compareDocumentPosition(sync) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('never renders the error text or reason label in the row', () => {
    const longError = `FetchError: ${'x'.repeat(490)}`;
    render(<TaskItem task={makeTask({ syncFailure: { ...SYNC_RETRYING, error: longError } })} />);

    const marker = screen.getByTitle(
      `Task status sync retrying — attempt 2. The daemon retries automatically. ${longError}`
    );
    expect(marker).toHaveTextContent(/^Task status sync retrying$/);
    expect(marker.textContent).not.toContain('FetchError');
    expect(marker.textContent).not.toContain('Send error');
  });
});
