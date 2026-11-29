import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessagesPanel } from './MessagesPanel';

const { mockChatroomMessagesPanel } = vi.hoisted(() => ({
  mockChatroomMessagesPanel: vi.fn(),
}));

vi.mock('../components/MessageInput', () => ({
  MessageInput: () => <div data-testid="message-input" />,
}));

vi.mock('../components/timeline/ChatroomMessagesPanel', () => ({
  ChatroomMessagesPanel: (props: { footer?: ReactNode }) => {
    mockChatroomMessagesPanel(props);
    return <div data-testid="chatroom-messages-panel">{props.footer}</div>;
  },
}));

describe('MessagesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards onRequestComposerFocus to ChatroomMessagesPanel', () => {
    const onRequestComposerFocus = vi.fn();
    render(<MessagesPanel chatroomId="room-1" onRequestComposerFocus={onRequestComposerFocus} />);

    expect(mockChatroomMessagesPanel).toHaveBeenCalledWith(
      expect.objectContaining({ onRequestComposerFocus })
    );
  });

  it('renders MessageInput when no composer override is given', () => {
    render(<MessagesPanel chatroomId="room-1" />);
    expect(screen.getByTestId('message-input')).toBeInTheDocument();
  });

  it('renders the composer override instead of MessageInput', () => {
    render(
      <MessagesPanel
        chatroomId="room-1"
        composerOverride={<div data-testid="composer-override" />}
      />
    );
    expect(screen.getByTestId('composer-override')).toBeInTheDocument();
    expect(screen.queryByTestId('message-input')).toBeNull();
  });
});
