import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '@workspace/backend/convex/_generated/api';
import { getFunctionName } from 'convex/server';
import type { FunctionReference } from 'convex/server';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkQueue } from './WorkQueue';
import type { WorkQueueProps } from './WorkQueue/types';

const mocks = vi.hoisted(() => ({
  counts: undefined as
    { pending: number; acknowledged: number; in_progress: number; queued: number } | undefined,
  tasks: undefined as
    { _id: string; status: string; content: string; syncFailure?: { state: string } }[] | undefined,
  pendingReview: [] as { _id: string }[],
  queued: undefined as
    | { _id: string; content: string; _creationTime: number; senderRole: string; type: string }[]
    | undefined,
  queueFrontSubmit: undefined as ((content: string) => Promise<void>) | undefined,
  forceCompleteModal: undefined as ((taskId: string) => Promise<void>) | undefined,
  promote: vi.fn(),
  completeTaskById: vi.fn(),
  otherMutation: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args?: { statusFilter?: string }) => {
    const functionName = getFunctionName(query as FunctionReference<'query'>);
    if (functionName === getFunctionName(api.tasks.listTasks)) return mocks.tasks;
    if (functionName === getFunctionName(api.tasks.getTaskCounts)) return mocks.counts;
    if (functionName === getFunctionName(api.messages.listQueued)) return mocks.queued;
    if (functionName === getFunctionName(api.backlog.listBacklogItems)) {
      return args?.statusFilter === 'pending_user_review' ? mocks.pendingReview : [];
    }
    if (functionName === getFunctionName(api.scheduledPrompts.listUpcoming)) return [];
    throw new Error(`Unexpected WorkQueue query: ${functionName}`);
  },
  useSessionMutation: (mutation: unknown) => {
    const functionName = getFunctionName(mutation as FunctionReference<'mutation'>);
    if (functionName === getFunctionName(api.tasks.promoteNextTask)) return mocks.promote;
    if (functionName === getFunctionName(api.tasks.completeTaskById)) {
      return mocks.completeTaskById;
    }
    return mocks.otherMutation;
  },
}));

vi.mock('./WorkQueue/TaskItem', () => ({
  TaskItem: ({ task, onClick }: { task: { content: string }; onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      {task.content}
    </button>
  ),
}));

vi.mock('./WorkQueue/PendingReviewModal/PendingReviewBacklogItem', () => ({
  PendingReviewBacklogItem: () => null,
}));
vi.mock('./WorkQueue/CompactBacklogItem', () => ({ CompactBacklogItem: () => null }));
vi.mock('./WorkQueue/CurrentTasksModal', () => ({ CurrentTasksModal: () => null }));
vi.mock('./WorkQueue/QueuedMessagesModal', () => ({ QueuedMessagesModal: () => null }));
vi.mock('./WorkQueue/BacklogQueueModal', () => ({ BacklogQueueModal: () => null }));
vi.mock('./BacklogCreateModal', () => ({ BacklogCreateModal: () => null }));
vi.mock('./BacklogItemDetailModal', () => ({ BacklogItemDetailModal: () => null }));
vi.mock('./QueueFrontMessageModal', () => ({
  QueueFrontMessageModal: ({ onSubmit }: { onSubmit: (content: string) => Promise<void> }) => {
    mocks.queueFrontSubmit = onSubmit;
    return null;
  },
}));
vi.mock('./ReviewPanel', () => ({ ReviewPanel: () => null }));
vi.mock('./TaskDetailModal', () => ({
  TaskDetailModal: ({
    task,
    onForceComplete,
  }: {
    task: { syncFailure?: { state: string } };
    onForceComplete: (taskId: string) => Promise<void>;
  }) => {
    mocks.forceCompleteModal = onForceComplete;
    return <div data-testid="task-detail-probe">{task.syncFailure?.state ?? 'none'}</div>;
  },
}));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuTrigger: () => null,
}));

const chatroomId = 'chatroom-one' as WorkQueueProps['chatroomId'];
const eligibleCounts = { pending: 0, acknowledged: 0, in_progress: 0, queued: 1 };

describe('WorkQueue manual queue recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.counts = eligibleCounts;
    mocks.tasks = [];
    mocks.pendingReview = [];
    mocks.queued = [];
    mocks.promote = vi.fn().mockResolvedValue({ reason: 'success' });
    mocks.otherMutation = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  async function elapse(ms: number) {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  }

  it('shows after two seconds from occupancy alone, without agent status context', async () => {
    render(<WorkQueue chatroomId={chatroomId} />);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(1999);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(1);
    expect(screen.getByRole('button', { name: 'Start Next' })).toBeInTheDocument();
  });

  it.each(['pending', 'acknowledged', 'in_progress'])(
    'hides recovery while a %s task is active',
    async (status) => {
      mocks.counts = { ...eligibleCounts, [status]: 1 };
      render(<WorkQueue chatroomId={chatroomId} />);
      await elapse(2500);
      expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    }
  );

  it('hides during loading and when the queue is empty', async () => {
    mocks.tasks = undefined;
    const { rerender } = render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2500);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    mocks.tasks = [];
    mocks.counts = { ...eligibleCounts, queued: 0 };
    rerender(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2500);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
  });

  it('restarts the full delay after a visible notice becomes busy and when switching rooms', async () => {
    const { rerender } = render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2000);
    expect(screen.getByRole('button', { name: 'Start Next' })).toBeInTheDocument();

    mocks.counts = { ...eligibleCounts, pending: 1 };
    rerender(<WorkQueue chatroomId={chatroomId} />);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(2500);

    mocks.counts = eligibleCounts;
    rerender(<WorkQueue chatroomId={chatroomId} />);
    await elapse(1999);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(1);
    expect(screen.getByRole('button', { name: 'Start Next' })).toBeInTheDocument();

    rerender(<WorkQueue chatroomId={'chatroom-two' as WorkQueueProps['chatroomId']} />);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(1999);
    expect(screen.queryByRole('button', { name: 'Start Next' })).not.toBeInTheDocument();
    await elapse(1);
    expect(screen.getByRole('button', { name: 'Start Next' })).toBeInTheDocument();
  });

  it('calls promotion once with the room id, reports success, and prevents duplicate clicks', async () => {
    let resolvePromotion!: (value: { reason: 'success' }) => void;
    mocks.promote.mockReturnValue(
      new Promise((resolve) => {
        resolvePromotion = resolve;
      })
    );
    render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2000);
    const button = screen.getByRole('button', { name: 'Start Next' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.promote).toHaveBeenCalledTimes(1);
    expect(mocks.promote).toHaveBeenCalledWith({ chatroomId });
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Starting…' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => resolvePromotion({ reason: 'success' }));
    expect(screen.queryByTestId('work-queue-feedback')).not.toBeInTheDocument();
  });

  it.each([
    ['active_task_exists', 'A task is already active'],
    ['no_queued_tasks', 'No queued tasks remain'],
  ] as const)('reports %s result', async (reason, message) => {
    mocks.promote.mockResolvedValue({ reason });
    render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Start Next' }));
    await act(async () => Promise.resolve());
    expect(screen.getByRole('status')).toHaveTextContent(message);
  });

  it('reports errors and allows another attempt', async () => {
    mocks.promote.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValue({
      reason: 'success',
    });
    render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Start Next' }));
    await act(async () => Promise.resolve());
    expect(screen.getByRole('alert')).toHaveTextContent('network unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Start Next' }));
    await act(async () => Promise.resolve());
    expect(mocks.promote).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('work-queue-feedback')).not.toBeInTheDocument();
  });

  it('dismisses a start-next failure', async () => {
    mocks.promote.mockRejectedValue(new Error('network unavailable'));
    render(<WorkQueue chatroomId={chatroomId} />);
    await elapse(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Start Next' }));
    await act(async () => Promise.resolve());
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a mark-reviewed failure in the slot', async () => {
    mocks.pendingReview = [{ _id: 'review-1' }];
    mocks.otherMutation = vi.fn().mockRejectedValue(new Error('boom'));
    render(<WorkQueue chatroomId={chatroomId} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as reviewed' }));
    await act(async () => Promise.resolve());
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to mark items as reviewed');
  });

  it('drops the mark-reviewed success confirmation', async () => {
    mocks.pendingReview = [{ _id: 'review-1' }];
    mocks.otherMutation = vi.fn().mockResolvedValue({ completed: 1 });
    render(<WorkQueue chatroomId={chatroomId} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as reviewed' }));
    await act(async () => Promise.resolve());
    expect(mocks.otherMutation).toHaveBeenCalledWith({ chatroomId });
    expect(screen.queryByTestId('work-queue-feedback')).not.toBeInTheDocument();
  });

  it('adds a front-of-queue message without a success confirmation', async () => {
    render(<WorkQueue chatroomId={chatroomId} />);
    await act(async () => {
      await mocks.queueFrontSubmit?.('hello');
    });
    expect(mocks.otherMutation).toHaveBeenCalledWith({ chatroomId, content: 'hello' });
    expect(screen.queryByTestId('work-queue-feedback')).not.toBeInTheDocument();
  });
});

describe('WorkQueue task detail live sync record', () => {
  beforeEach(() => {
    mocks.counts = eligibleCounts;
    mocks.tasks = [];
    mocks.pendingReview = [];
    mocks.queued = [];
    mocks.promote = vi.fn().mockResolvedValue({ reason: 'success' });
    mocks.otherMutation = vi.fn().mockResolvedValue(undefined);
  });

  it('updates the open task detail modal from the live tasks subscription', () => {
    mocks.tasks = [
      {
        _id: 'task-sync-1',
        status: 'in_progress',
        content: 'Sync failure live task',
        syncFailure: { state: 'retrying' },
      },
    ];
    const { rerender } = render(<WorkQueue chatroomId={chatroomId} />);

    fireEvent.click(screen.getByRole('button', { name: 'Sync failure live task' }));
    expect(screen.getByTestId('task-detail-probe')).toHaveTextContent('retrying');

    mocks.tasks = [
      {
        _id: 'task-sync-1',
        status: 'in_progress',
        content: 'Sync failure live task',
        syncFailure: { state: 'failed' },
      },
    ];
    rerender(<WorkQueue chatroomId={chatroomId} />);
    expect(screen.getByTestId('task-detail-probe')).toHaveTextContent('failed');

    mocks.tasks = [
      { _id: 'task-sync-1', status: 'in_progress', content: 'Sync failure live task' },
    ];
    rerender(<WorkQueue chatroomId={chatroomId} />);
    expect(screen.getByTestId('task-detail-probe')).toHaveTextContent('none');
  });
});

describe('WorkQueue close all acknowledged action', () => {
  beforeEach(() => {
    mocks.counts = eligibleCounts;
    mocks.tasks = [];
    mocks.pendingReview = [];
    mocks.queued = [];
    mocks.promote = vi.fn().mockResolvedValue({ reason: 'success' });
    mocks.otherMutation = vi.fn().mockResolvedValue(undefined);
    mocks.forceCompleteModal = undefined;
    mocks.completeTaskById = vi.fn().mockResolvedValue({
      success: true,
      taskId: 'unused',
      wasForced: true,
    });
  });

  it('closes only the acknowledged tasks directly, one call per task', async () => {
    mocks.tasks = [
      { _id: 'ack-1', status: 'acknowledged', content: 'Ack 1' },
      { _id: 'pending-1', status: 'pending', content: 'Pending 1' },
      { _id: 'progress-1', status: 'in_progress', content: 'Progress 1' },
      { _id: 'ack-2', status: 'acknowledged', content: 'Ack 2' },
    ];
    render(<WorkQueue chatroomId={chatroomId} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Close All Acknowledged' }));
    await act(async () => Promise.resolve());

    expect(mocks.completeTaskById).toHaveBeenCalledTimes(2);
    expect(mocks.completeTaskById.mock.calls).toEqual([
      [{ taskId: 'ack-1', force: true, direct: true }],
      [{ taskId: 'ack-2', force: true, direct: true }],
    ]);
  });

  it('closes the remaining acknowledged tasks when one call fails', async () => {
    mocks.tasks = [
      { _id: 'ack-1', status: 'acknowledged', content: 'Ack 1' },
      { _id: 'ack-2', status: 'acknowledged', content: 'Ack 2' },
    ];
    mocks.completeTaskById = vi.fn(({ taskId }: { taskId: string }) =>
      taskId === 'ack-1'
        ? Promise.reject(new Error('Cannot complete task with status: completed'))
        : Promise.resolve({ success: true, taskId, wasForced: true })
    );
    render(<WorkQueue chatroomId={chatroomId} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Close All Acknowledged' }));
    await act(async () => Promise.resolve());

    expect(mocks.completeTaskById.mock.calls.map((call) => call[0])).toEqual([
      { taskId: 'ack-1', force: true, direct: true },
      { taskId: 'ack-2', force: true, direct: true },
    ]);
  });

  it('sends no mutation when no current task is acknowledged', async () => {
    mocks.tasks = [{ _id: 'pending-1', status: 'pending', content: 'Pending 1' }];
    render(<WorkQueue chatroomId={chatroomId} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Close All Acknowledged' }));
    await act(async () => Promise.resolve());

    expect(mocks.completeTaskById).not.toHaveBeenCalled();
  });

  it('force-completes from the task detail modal without the direct flag', async () => {
    mocks.tasks = [{ _id: 'ack-1', status: 'acknowledged', content: 'Ack 1' }];
    render(<WorkQueue chatroomId={chatroomId} />);

    fireEvent.click(screen.getByRole('button', { name: 'Ack 1' }));
    await act(async () => {
      await mocks.forceCompleteModal?.('ack-1');
    });

    expect(mocks.completeTaskById).toHaveBeenCalledTimes(1);
    expect(mocks.completeTaskById).toHaveBeenCalledWith({ taskId: 'ack-1', force: true });
  });
});

function queuedMessage(id: string, content: string) {
  return {
    _id: id,
    content,
    _creationTime: Date.now(),
    senderRole: 'user',
    type: 'message',
  };
}

describe('WorkQueue queued section', () => {
  beforeEach(() => {
    mocks.counts = eligibleCounts;
    mocks.tasks = [];
    mocks.pendingReview = [];
    mocks.queued = [];
    mocks.promote = vi.fn().mockResolvedValue({ reason: 'success' });
    mocks.otherMutation = vi.fn().mockResolvedValue(undefined);
  });

  it('shows a loading label and skeletons instead of the empty text while listQueued is loading', () => {
    mocks.queued = undefined;
    render(<WorkQueue chatroomId={chatroomId} />);

    expect(screen.getByText('Queued (…)')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
    expect(screen.queryByText('No queued messages')).not.toBeInTheDocument();
  });

  it('renders at most three rows with handles and hints that more rows exist below', () => {
    mocks.queued = [
      queuedMessage('q1', 'Message A'),
      queuedMessage('q2', 'Message B'),
      queuedMessage('q3', 'Message C'),
      queuedMessage('q4', 'Message D'),
      queuedMessage('q5', 'Message E'),
    ];
    render(<WorkQueue chatroomId={chatroomId} />);

    const queuedSection = screen.getByText('Queued (5)').closest('section');
    if (!queuedSection) throw new Error('Queued section not found');
    expect(queuedSection.querySelectorAll('[data-queued-id]')).toHaveLength(3);
    expect(queuedSection.querySelectorAll('[data-testid^="queued-reorder-handle-"]')).toHaveLength(
      3
    );
    expect(screen.getByRole('button', { name: 'View More (2 more items)' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('queued-reorder-handle-q3'));

    const moveDown = screen.getByTestId('queued-move-down');
    expect(moveDown).toBeDisabled();
    expect(moveDown).toHaveAttribute('title', 'Open the full list to move further');
  });

  it('renders no reorder handle for a single queued message', () => {
    mocks.queued = [queuedMessage('q1', 'Only message')];
    render(<WorkQueue chatroomId={chatroomId} />);

    expect(screen.getByText('Only message')).toBeInTheDocument();
    expect(
      document.querySelector('[data-testid^="queued-reorder-handle-"]')
    ).not.toBeInTheDocument();
  });
});
