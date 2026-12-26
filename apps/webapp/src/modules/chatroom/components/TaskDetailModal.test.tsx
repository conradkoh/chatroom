/**
 * TaskDetailModal tests — structured handoff rendering + click-to-edit
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskDetailModal } from './TaskDetailModal';
import type { TaskStatus } from '../../../domain/entities/task';
import { formatTimestamp, formatTimestampFull } from '../utils/chatroomTimestamp';

const mocks = vi.hoisted(() => ({
  redeliverTask: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.redeliverTask,
  useSessionQuery: () => undefined,
}));

vi.mock('next/dynamic', () => ({
  default: () =>
    function MockRichTextEditor({
      value,
      onChange,
      initialClickCoords,
    }: {
      value: string;
      onChange: (value: string) => void;
      initialClickCoords?: { left: number; top: number } | null;
    }) {
      return (
        <textarea
          data-testid="task-rich-text-editor"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          data-initial-click-coords={
            initialClickCoords ? `${initialClickCoords.left},${initialClickCoords.top}` : ''
          }
        />
      );
    },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    tasks: {
      updateTask: 'tasks:updateTask',
      deleteTask: 'tasks:deleteTask',
      stopTask: 'tasks:stopTask',
      completeTask: 'tasks:completeTask',
    },
  },
}));

vi.mock('../attachments', () => ({
  useAttachments: () => ({
    add: vi.fn(),
    isAttached: () => false,
  }),
}));

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => (
    <div>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
  }) => <button onClick={onClick}>{children}</button>,
  DropdownMenuSeparator: () => <hr />,
}));

const ENVELOPE_TASK = {
  _id: 'task-env-1' as Id<'chatroom_tasks'>,
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  createdBy: 'planner',
  content: `<user-message>User request here</user-message>
<additional-context>Supporting constraints</additional-context>
<grounding>Research notes</grounding>
<builder-handoff>## Goal\nDo the thing</builder-handoff>`,
  status: 'pending' as TaskStatus,
  createdAt: 1000,
  updatedAt: 1000,
  queuePosition: 1,
};

const STRUCTURED_REPORT_TASK = {
  _id: 'task-report-1' as Id<'chatroom_tasks'>,
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  createdBy: 'planner',
  content: `<handoff-overview>## Summary\nDone</handoff-overview>
<handoff-proofs>## Proof</handoff-proofs>
<handoff-direction>## Decisions\nJWT</handoff-direction>
<handoff-notes>## Notes\nNone</handoff-notes>
<handoff-action>## Tech Debt\nNone</handoff-action>`,
  status: 'in_progress' as TaskStatus,
  createdAt: 2000,
  updatedAt: 2000,
  queuePosition: 0,
};

const PLAIN_TASK = {
  _id: 'task-plain-1' as Id<'chatroom_tasks'>,
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  createdBy: 'user',
  content: '## Summary\nJust a plain markdown task.',
  status: 'pending' as TaskStatus,
  createdAt: 3000,
  updatedAt: 3000,
  queuePosition: 2,
};

const RETRYING_DELIVERY_TASK = {
  ...PLAIN_TASK,
  deliveryFailure: { reason: 'delivery_retrying' as const, occurredAt: 4000 },
};

const PAUSED_DELIVERY_TASK = {
  ...PLAIN_TASK,
  deliveryFailure: { reason: 'redelivery_exhausted' as const, occurredAt: 4000 },
};

const COMPLETED_RETRYING_DELIVERY_TASK = {
  ...RETRYING_DELIVERY_TASK,
  status: 'completed' as TaskStatus,
};

const COMPLETED_PAUSED_DELIVERY_TASK = {
  ...PAUSED_DELIVERY_TASK,
  status: 'completed' as TaskStatus,
};

const SYNC_FAILED_TASK = {
  ...PLAIN_TASK,
  syncFailure: {
    state: 'failed' as const,
    reason: 'backend_rejected' as const,
    error: 'daemon.taskProjection.apply returned rejected',
    attempts: 3,
    firstFailureAt: 4000,
    lastAttemptAt: 5000,
  },
};

const SYNC_RETRYING_TASK = {
  ...PLAIN_TASK,
  syncFailure: {
    state: 'retrying' as const,
    reason: 'send_error' as const,
    error: 'FetchError: Could not reach Convex',
    attempts: 2,
    firstFailureAt: 4000,
    lastAttemptAt: 5000,
  },
};

const defaultProps = {
  onClose: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onForceComplete: vi.fn(),
};

beforeEach(() => {
  mocks.redeliverTask.mockReset();
});

describe('TaskDetailModal — structured handoff', () => {
  beforeEach(() => {
    document.body.style.overflow = '';
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  it('renders HandoffEnvelopeView for structured envelope task', () => {
    render(<TaskDetailModal isOpen task={ENVELOPE_TASK} {...defaultProps} />);
    expect(screen.getByTestId('handoff-envelope-view')).toBeInTheDocument();
    expect(screen.getByTestId('handoff-section-user-message')).toBeInTheDocument();
    expect(screen.getByTestId('handoff-section-additional-context')).toBeInTheDocument();
  });

  it('renders HandoffReportView for structured report task', () => {
    render(<TaskDetailModal isOpen task={STRUCTURED_REPORT_TASK} {...defaultProps} />);
    expect(screen.getByTestId('handoff-report-view')).toBeInTheDocument();
  });

  it('renders plain markdown for non-handoff task', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);
    expect(screen.getByText('Just a plain markdown task.')).toBeInTheDocument();
    expect(screen.queryByTestId('handoff-envelope-view')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-report-view')).not.toBeInTheDocument();
  });

  it('opens in view mode for an editable task (no Save on open)', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);
    expect(screen.queryByText('Save')).not.toBeInTheDocument();
  });

  it('clicking the content area enters edit mode', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    fireEvent.click(screen.getByText('Just a plain markdown task.'));

    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByText('Cancel')).toBeInTheDocument();
  });

  it('does not show an Edit item in the Actions menu', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    fireEvent.click(screen.getByText('Actions'));
    expect(screen.queryByText('Edit')).not.toBeInTheDocument();
  });

  it('clicking the Raw toggle in HandoffEnvelopeView does NOT enter edit mode', () => {
    render(<TaskDetailModal isOpen task={ENVELOPE_TASK} {...defaultProps} />);

    fireEvent.click(screen.getByTestId('handoff-raw-toggle'));

    expect(screen.queryByText('Save')).not.toBeInTheDocument();
  });

  it('renders a retrying warning with its tooltip when delivery keeps failing', () => {
    render(<TaskDetailModal isOpen task={RETRYING_DELIVERY_TASK} {...defaultProps} />);

    const warning = screen.getByTitle(
      'Delivery has failed more than 3 times and is still being retried (up to once a minute). Check the agent and its provider.'
    );
    expect(warning).toHaveTextContent('Retrying delivery — something may be wrong');
  });

  it('renders a paused delivery when automatic redelivery has stopped', () => {
    render(<TaskDetailModal isOpen task={PAUSED_DELIVERY_TASK} {...defaultProps} />);

    expect(screen.getByText('Delivery paused — restart the agent to resume')).toBeInTheDocument();
    expect(
      screen.getByTitle(
        'Automatic redelivery stopped for this task (repeated failures or a turn without a handoff). Restart the agent to resume.'
      )
    ).toBeInTheDocument();
  });

  it('hides the retrying warning on a completed task', () => {
    render(<TaskDetailModal isOpen task={COMPLETED_RETRYING_DELIVERY_TASK} {...defaultProps} />);

    expect(
      screen.queryByText('Retrying delivery — something may be wrong')
    ).not.toBeInTheDocument();
  });

  it('still shows a paused delivery on a completed task', () => {
    render(<TaskDetailModal isOpen task={COMPLETED_PAUSED_DELIVERY_TASK} {...defaultProps} />);

    expect(screen.getByText('Delivery paused — restart the agent to resume')).toBeInTheDocument();
  });
});

describe('TaskDetailModal sync failure block', () => {
  it('renders the failed block as the first child of the modal body with every field', () => {
    render(<TaskDetailModal isOpen task={SYNC_FAILED_TASK} {...defaultProps} />);

    const block = screen.getByTestId('task-sync-failure');
    const body = document.querySelector('[data-slot="fixed-modal-body"]');
    expect(body?.firstElementChild).toBe(block);
    expect(block).toHaveAttribute('data-sync-state', 'failed');
    expect(block.className).toContain('shrink-0');
    expect(block.className).toContain('border-chatroom-border-strong');
    expect(block.className).toContain('bg-chatroom-bg-surface');

    const state = screen.getByText('Task status sync failed');
    expect(state.className).toContain('text-chatroom-status-error');
    expect(state.querySelector('.lucide-cloud-off')).not.toBeNull();
    expect(screen.getByText('Reason: Server rejected the update')).toBeInTheDocument();
    expect(screen.getByText('Attempts: 3')).toBeInTheDocument();
    expect(screen.getByText('Attempts: 3').className).toContain('font-mono');
    expect(screen.getByText('Attempts: 3').className).toContain('tabular-nums');
    const lastAttempt = screen.getByTitle(formatTimestampFull(5000));
    expect(lastAttempt).toHaveTextContent(formatTimestamp(5000));
    expect(lastAttempt.parentElement?.textContent).toBe(`Last attempt: ${formatTimestamp(5000)}`);
    expect(block).toHaveTextContent('daemon.taskProjection.apply returned rejected');

    const errorBox = block.querySelector('p');
    expect(errorBox?.className).toContain('max-h-32');
    expect(errorBox?.className).toContain('overflow-y-auto');
    expect(errorBox?.className).toContain('font-mono');
    expect(block.querySelectorAll('button')).toHaveLength(0);
    expect(block.querySelector('[tabindex]')).toBeNull();
  });

  it('renders the retrying block with the warning tone', () => {
    render(<TaskDetailModal isOpen task={SYNC_RETRYING_TASK} {...defaultProps} />);

    const block = screen.getByTestId('task-sync-failure');
    expect(block).toHaveAttribute('data-sync-state', 'retrying');
    const state = screen.getByText('Task status sync retrying');
    expect(state.className).toContain('text-chatroom-status-warning');
    expect(state.querySelector('.lucide-refresh-cw')).not.toBeNull();
    expect(screen.getByText('Reason: Send error')).toBeInTheDocument();
    expect(screen.getByText('Attempts: 2')).toBeInTheDocument();
  });

  it.each([
    ['send_error', 'Send error'],
    ['backend_rejected', 'Server rejected the update'],
    ['superseded', 'Server status differs'],
    ['invalid_fact', 'Invalid update'],
  ] as const)('renders the %s reason as %s', (reason, label) => {
    render(
      <TaskDetailModal
        isOpen
        task={{
          ...SYNC_FAILED_TASK,
          syncFailure: { ...SYNC_FAILED_TASK.syncFailure, reason },
        }}
        {...defaultProps}
      />
    );

    expect(screen.getByText(`Reason: ${label}`)).toBeInTheDocument();
  });

  it.each(['pending', 'acknowledged', 'in_progress', 'completed'] as const)(
    'renders the sync block on a %s task',
    (status) => {
      render(<TaskDetailModal isOpen task={{ ...SYNC_FAILED_TASK, status }} {...defaultProps} />);

      expect(screen.getByTestId('task-sync-failure')).toBeInTheDocument();
    }
  );

  it('renders no block when the record is absent', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    expect(screen.queryByTestId('task-sync-failure')).not.toBeInTheDocument();
  });

  it('renders Unknown error for an empty trimmed error', () => {
    render(
      <TaskDetailModal
        isOpen
        task={{
          ...SYNC_FAILED_TASK,
          syncFailure: { ...SYNC_FAILED_TASK.syncFailure, error: '   ' },
        }}
        {...defaultProps}
      />
    );

    expect(screen.getByTestId('task-sync-failure').querySelector('p')).toHaveTextContent(
      'Unknown error'
    );
  });

  it('renders a 500-character error in full inside the capped box', () => {
    const longError = 'x'.repeat(500);
    render(
      <TaskDetailModal
        isOpen
        task={{
          ...SYNC_RETRYING_TASK,
          syncFailure: { ...SYNC_RETRYING_TASK.syncFailure, error: longError },
        }}
        {...defaultProps}
      />
    );

    const errorBox = screen.getByTestId('task-sync-failure').querySelector('p');
    expect(errorBox).toHaveTextContent(longError);
    expect(errorBox?.className).toContain('max-h-32');
    expect(errorBox?.className).toContain('overflow-y-auto');
  });

  it('renders the block beside the header delivery failure', () => {
    render(
      <TaskDetailModal
        isOpen
        task={{
          ...SYNC_FAILED_TASK,
          deliveryFailure: { reason: 'no_agent_config', occurredAt: 4000 },
        }}
        {...defaultProps}
      />
    );

    expect(screen.getByText('Delivery failed: no agent config')).toBeInTheDocument();
    expect(screen.getByTestId('task-sync-failure')).toBeInTheDocument();
  });

  it('keeps the block visible in edit mode and does not enter edit mode when clicked', () => {
    render(<TaskDetailModal isOpen task={SYNC_FAILED_TASK} {...defaultProps} />);

    fireEvent.click(screen.getByTestId('task-sync-failure'));
    expect(screen.queryByText('Save')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Just a plain markdown task.'));
    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByTestId('task-sync-failure')).toBeInTheDocument();
  });
});

describe('TaskDetailModal — redeliver feedback', () => {
  const clickRedeliver = () =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Redeliver task' }));
    });

  it('stays silent when the redelivery succeeds', async () => {
    mocks.redeliverTask.mockResolvedValue({ taskId: PLAIN_TASK._id, updatedAt: 4000 });
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    await clickRedeliver();

    expect(mocks.redeliverTask).toHaveBeenCalledWith({ taskId: PLAIN_TASK._id });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a redelivery failure as alert text on the modal', async () => {
    mocks.redeliverTask.mockRejectedValue(new Error('Redelivery is unavailable'));
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    await clickRedeliver();

    expect(screen.getByRole('alert')).toHaveTextContent('Redelivery is unavailable');
  });
});

describe('TaskDetailModal read-only rich text body', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it('R7-S1 Each read-only rich-text body is one focus stop with an accessible role and exact name', () => {
    const { unmount } = render(
      <TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} isProtected />
    );
    const region = screen.getByRole('region', { name: 'Task content' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain('focus-visible:ring-inset');

    unmount();
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);
    expect(screen.getByRole('button', { name: 'Edit task content' })).toHaveAttribute(
      'tabindex',
      '0'
    );
  });

  it('R6-S4 A plain click on non-interactive content inside a click-to-edit wrapper enters edit mode', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    fireEvent.click(screen.getByText('Just a plain markdown task.'));

    expect(screen.getByText('Save')).toBeInTheDocument();
  });

  it('R6-S8 Enter or Space on the focused wrapper enters edit mode', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);

    fireEvent.keyDown(screen.getByTestId('task-detail-view-body'), { key: 'Enter' });
    expect(screen.getByText('Save')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.keyDown(screen.getByTestId('task-detail-view-body'), { key: ' ' });
    expect(screen.getByText('Save')).toBeInTheDocument();
  });

  it('R6-S6 A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection', () => {
    render(<TaskDetailModal isOpen task={PLAIN_TASK} {...defaultProps} />);
    const body = screen.getByTestId('task-detail-view-body');
    const text = screen.getByText('Just a plain markdown task.');
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.click(text);

    expect(screen.queryByText('Save')).not.toBeInTheDocument();
    expect(body).toBeInTheDocument();
    expect(selection?.toString()).toBe('Just a plain markdown task.');
  });
});
