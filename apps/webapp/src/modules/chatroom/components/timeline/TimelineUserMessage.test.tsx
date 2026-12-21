import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TimelineUserMessage } from './TimelineUserMessage';
import type { Message } from '../../types/message';

vi.mock('../../features/scheduled-prompts/components/ScheduledPromptDetailDialog', () => ({
  ScheduledPromptDetailDialog: () => <div>DetailDialog</div>,
}));

vi.mock('../../features/prompt-record/components/PromptRecordDialog', () => ({
  PromptRecordDialog: () => <div data-testid="prompt-record-dialog" />,
}));

vi.mock('./TimelineMarkdownBody', () => ({
  TimelineMarkdownBody: ({ content }: { content: string }) => <div>{content}</div>,
}));

vi.mock('./TimelineMessageFooter', () => ({
  TimelineMessageFooter: () => <div>Footer</div>,
}));

function createMessage(overrides: Partial<Message> = {}): Message {
  return {
    _id: 'msg-1',
    type: 'message',
    senderRole: 'user',
    content: 'hello',
    _creationTime: 1000,
    ...overrides,
  };
}

const STATUS_LABELS = ['pending', 'acknowledged', 'in progress', 'done', 'cancelled', 'backlog'];

describe('TimelineUserMessage', () => {
  it('shows scheduled badge for sourcePlatform scheduled', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ sourcePlatform: 'scheduled' })}
        chatroomId="room-1"
      />
    );
    expect(screen.getByTestId('scheduled-message-badge')).toBeInTheDocument();
  });

  it('shows scheduled badge for scheduledPromptId', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ scheduledPromptId: 'prompt-1' })}
        chatroomId="room-1"
      />
    );
    expect(screen.getByTestId('scheduled-message-badge')).toBeInTheDocument();
  });

  it('shows telegram badge for telegram messages', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ sourcePlatform: 'telegram' })}
        chatroomId="room-1"
      />
    );
    expect(screen.getByText('Telegram')).toBeInTheDocument();
  });

  it('renders message content', () => {
    render(<TimelineUserMessage message={createMessage()} chatroomId="room-1" />);
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('renders "user → planner" in the default header right slot', () => {
    render(
      <TimelineUserMessage message={createMessage({ targetRole: 'planner' })} chatroomId="room-1" />
    );
    const header = screen.getByTestId('timeline-message-header');
    expect(header).toHaveTextContent('user');
    expect(header).toHaveTextContent('planner');

    const route = screen.getByTestId('timeline-message-route');
    const defaultRow = route.parentElement as HTMLElement;
    expect(defaultRow.lastElementChild).toBe(route);
  });

  it('omits arrow and target when targetRole is absent', () => {
    render(<TimelineUserMessage message={createMessage()} chatroomId="room-1" />);
    const header = screen.getByTestId('timeline-message-header');
    expect(header).toHaveTextContent('user');

    const route = screen.getByTestId('timeline-message-route');
    expect(route.textContent).toBe('user');
    expect(route.querySelector('svg')).toBeNull();
  });

  it('shows queued on the left and the route on the right for queued messages', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ isQueued: true, targetRole: 'planner' })}
        chatroomId="room-1"
      />
    );
    const header = screen.getByTestId('timeline-message-header');
    expect(header).toHaveTextContent('queued');
    expect(header).toHaveTextContent('planner');

    const route = screen.getByTestId('timeline-message-route');
    const defaultRow = route.parentElement as HTMLElement;
    expect(defaultRow.lastElementChild).toBe(route);
    expect(defaultRow.firstElementChild).toHaveTextContent('queued');
  });

  it.each(['pending', 'acknowledged', 'in_progress', 'completed', 'cancelled', 'backlog'])(
    'renders no task-status label for legacy payload with taskStatus=%s',
    (status) => {
      render(
        <TimelineUserMessage
          // Legacy payloads may still carry taskStatus; the header must ignore it.
          message={{ ...createMessage(), taskStatus: status } as unknown as Message}
          chatroomId="room-1"
        />
      );
      const header = screen.getByTestId('timeline-message-header');
      for (const label of STATUS_LABELS) {
        expect(header).not.toHaveTextContent(label);
      }
    }
  );

  it('does not show message text in default header', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ content: 'default header text' })}
        chatroomId="room-1"
      />
    );
    const header = screen.getByTestId('timeline-message-header');
    expect(header).not.toHaveTextContent('default header text');
    expect(screen.getByText('default header text')).toBeInTheDocument();
  });
});

describe('TimelineUserMessage prompt record control', () => {
  it('renders no control when availability is omitted', () => {
    render(<TimelineUserMessage message={createMessage()} chatroomId="room-1" />);
    expect(screen.queryByTestId('view-system-prompt')).toBeNull();
  });

  it('renders no control when availability is false', () => {
    render(
      <TimelineUserMessage
        message={createMessage()}
        chatroomId="room-1"
        promptRecordAvailable={false}
      />
    );
    expect(screen.queryByTestId('view-system-prompt')).toBeNull();
  });

  it('renders the control after the footer when available', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ taskId: 'task-1' })}
        chatroomId="room-1"
        promptRecordAvailable
      />
    );

    const control = screen.getByRole('button', { name: 'View system prompt' });
    const container = screen.getByTestId('timeline-user-prompt-record');
    expect(container).toContainElement(control);

    const footer = screen.getByText('Footer');
    expect(footer.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Header, body and footer each render exactly once.
    expect(screen.getAllByTestId('timeline-message-header')).toHaveLength(1);
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.getAllByText('Footer')).toHaveLength(1);
  });

  it('mounts the prompt record when the control is clicked', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ taskId: 'task-1' })}
        chatroomId="room-1"
        promptRecordAvailable
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'View system prompt' }));

    expect(screen.getByTestId('prompt-record-dialog')).toBeInTheDocument();
  });

  it('keeps the eager row identity and adds no collapse affordance', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ taskId: 'task-1' })}
        chatroomId="room-1"
        promptRecordAvailable
      />
    );

    const row = screen.getByTestId('timeline-user-message');
    expect(within(row).queryByTestId('timeline-handoff-trigger')).not.toBeInTheDocument();
    expect(within(row).queryByTestId('timeline-handoff-preview')).not.toBeInTheDocument();
  });
});

describe('TimelineUserMessage New Session marker', () => {
  const queryMarker = () => screen.queryByTestId('timeline-new-session-marker');
  const getMarker = () => screen.getByTestId('timeline-new-session-marker');

  it('renders no marker node when the field is absent or false', () => {
    render(<TimelineUserMessage message={createMessage()} chatroomId="room-1" />);
    expect(queryMarker()).toBeNull();

    render(
      <TimelineUserMessage
        message={createMessage({ startInNewSession: false })}
        chatroomId="room-1"
      />
    );
    expect(queryMarker()).toBeNull();
  });

  it('renders the marker first in the left group and before the route', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ targetRole: 'planner', startInNewSession: true })}
        chatroomId="room-1"
      />
    );
    const marker = getMarker();
    const route = screen.getByTestId('timeline-message-route');
    const row = route.parentElement as HTMLElement;
    expect(row.firstElementChild?.firstElementChild).toBe(marker);
    expect(marker.compareDocumentPosition(route) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.lastElementChild).toBe(route);
  });

  it('sits before the queued badge', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ isQueued: true, startInNewSession: true, targetRole: 'planner' })}
        chatroomId="room-1"
      />
    );
    const marker = getMarker();
    const queued = screen.getByText('queued');
    expect(marker.compareDocumentPosition(queued) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sits before the Telegram and Scheduled badges and keeps both', () => {
    render(
      <TimelineUserMessage
        message={createMessage({
          sourcePlatform: 'telegram',
          scheduledPromptId: 'prompt-1',
          startInNewSession: true,
        })}
        chatroomId="room-1"
      />
    );
    const marker = getMarker();
    expect(
      marker.compareDocumentPosition(screen.getByText('Telegram')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      marker.compareDocumentPosition(screen.getByTestId('scheduled-message-badge')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByTestId('scheduled-message-badge').tagName).toBe('BUTTON');
  });

  it('keeps the header at exactly one row with the marker', () => {
    render(
      <TimelineUserMessage
        message={createMessage({ startInNewSession: true })}
        chatroomId="room-1"
      />
    );
    const row = screen.getByTestId('timeline-message-header').firstElementChild as HTMLElement;
    expect(row).toHaveClass('h-8', 'items-center', 'gap-2', 'min-w-0');
    expect(row).not.toHaveClass('flex-wrap');
    expect(row.children).toHaveLength(2);
  });
});

describe('TimelineUserMessage read-only rich text region', () => {
  it('R7-S1 Each read-only rich-text body is one focus stop with an accessible role and exact name', () => {
    render(<TimelineUserMessage message={createMessage()} chatroomId="room-1" />);
    const region = screen.getByRole('region', { name: 'Message content' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain('focus-visible:ring-chatroom-accent');
  });

  it('R7-S7 Empty or loading bodies expose no body focus stop', () => {
    render(<TimelineUserMessage message={createMessage({ content: '   ' })} chatroomId="room-1" />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});
