/**
 * QueuedMessageEnvelopeControls — Unit Tests
 *
 * Verifies the shared stateless session editor, pending guards, error mapping,
 * and event isolation from an enclosing row.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { createTaskEnvelope, type TaskEnvelopeV1 } from '@workspace/shared/domain/task-envelope';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { QueuedMessageEnvelopeControls } from './QueuedMessageEnvelopeControls';
import type { Message } from '../types/message';

const { mockUpdate } = vi.hoisted(() => ({ mockUpdate: vi.fn() }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockUpdate,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { messages: { updateQueuedMessageEnvelope: 'messages:updateQueuedMessageEnvelope' } },
}));

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    _id: 'msg-1',
    type: 'message',
    senderRole: 'user',
    content: 'Hello world',
    _creationTime: Date.now(),
    isQueued: true,
    ...overrides,
  };
}

function renderControls(message: Message) {
  return render(<QueuedMessageEnvelopeControls message={message} />);
}

function sessionToggle() {
  return screen.getByTestId('queued-message-session-toggle');
}

beforeEach(() => {
  mockUpdate.mockReset();
  mockUpdate.mockResolvedValue(undefined);
});

describe('QueuedMessageEnvelopeControls', () => {
  it('renders the session control without a mode control', async () => {
    const envelope: TaskEnvelopeV1 = {
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    };
    renderControls(makeMessage({ taskEnvelope: envelope }));

    expect(screen.queryByTestId('queued-message-mode-toggle')).not.toBeInTheDocument();
    expect(sessionToggle()).toBeInTheDocument();
    expect(sessionToggle()).toHaveAttribute('aria-pressed', 'false');

    // No dropdowns remain.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('session toggle flips continue → new preserving mode and current non-entry workflow', async () => {
    const envelope: TaskEnvelopeV1 = {
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'team', phase: 'implementation' },
    };
    renderControls(makeMessage({ taskEnvelope: envelope }));

    fireEvent.click(sessionToggle());

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdate).toHaveBeenCalledWith({
      queuedMessageId: 'msg-1' as Id<'chatroom_messageQueue'>,
      taskEnvelope: {
        version: 1,
        conversationMode: 'code',
        sessionPolicy: 'new',
        handoffWorkflow: { preset: 'team', phase: 'implementation' },
      },
    });
  });

  it('disables the session control while the mutation is pending and ignores duplicate taps', async () => {
    let release!: () => void;
    mockUpdate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    renderControls(
      makeMessage({
        taskEnvelope: createTaskEnvelope({ conversationMode: 'code', sessionPolicy: 'continue' }),
      })
    );

    fireEvent.click(sessionToggle());

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(sessionToggle()).toBeDisabled();
    });

    // A second tap attempt while pending must not add another call.
    fireEvent.click(sessionToggle());
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    release();
  });

  it('shows exactly "This task has already started." for a not-found mutation and reconciles to the prop', async () => {
    mockUpdate.mockRejectedValue(new Error('Queued message not found'));
    renderControls(
      makeMessage({
        taskEnvelope: createTaskEnvelope({ conversationMode: 'chat', sessionPolicy: 'continue' }),
      })
    );

    fireEvent.click(sessionToggle());

    await waitFor(() => {
      expect(screen.getByTestId('queued-message-envelope-error')).toHaveTextContent(
        'This task has already started.'
      );
    });
    expect(screen.getByRole('alert')).toHaveTextContent('This task has already started.');
    // The control remains reconciled to the reactive prop (no optimistic divergence).
    expect(sessionToggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows a concise generic error for other mutation failures', async () => {
    mockUpdate.mockRejectedValue(new Error('boom'));
    renderControls(
      makeMessage({
        taskEnvelope: createTaskEnvelope({ conversationMode: 'chat', sessionPolicy: 'continue' }),
      })
    );

    fireEvent.click(sessionToggle());

    await waitFor(() => {
      expect(screen.getByTestId('queued-message-envelope-error')).toHaveTextContent(
        'Failed to update queued task settings.'
      );
    });
  });

  it('keyboard and click on the session control do not activate an enclosing row', async () => {
    const rowClick = vi.fn();
    const rowKeyDown = vi.fn((e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
    });
    render(
      <div role="button" tabIndex={0} onClick={rowClick} onKeyDown={rowKeyDown} data-testid="row">
        <QueuedMessageEnvelopeControls
          message={makeMessage({
            taskEnvelope: createTaskEnvelope({
              conversationMode: 'code',
              sessionPolicy: 'continue',
            }),
          })}
        />
      </div>
    );

    const session = sessionToggle();
    expect(session.tagName).toBe('BUTTON');

    fireEvent.click(session);
    expect(rowClick).not.toHaveBeenCalled();

    fireEvent.keyDown(session, { key: 'Enter' });
    fireEvent.keyDown(session, { key: ' ' });
    expect(rowClick).not.toHaveBeenCalled();
    expect(rowKeyDown).not.toHaveBeenCalled();

    // Row-level Enter/Space still activates the row.
    fireEvent.keyDown(screen.getByTestId('row'), { key: 'Enter' });
    expect(rowKeyDown).toHaveBeenCalledTimes(1);
  });
});
