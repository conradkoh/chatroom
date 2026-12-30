/**
 * MessageInput — focus on open (regression evidence for chat-input autofocus)
 *
 * Opening a chatroom through paths that never call
 * requestComposerFocusAfterNavigation (sidebar, /app listing, ephemeral
 * children/sheet/dialog) mounts MessageInput fresh. The composer must take
 * focus on mount so the user can type at once when the chat panel is open.
 */

import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachmentsProvider } from '../attachments';
import { MessageInput } from './MessageInput';
import {
  requestComposerFocusAfterNavigation,
  resetPendingComposerFocusForTests,
  takePendingComposerFocus,
} from '../utils/pendingComposerFocus';

const mockSendMessage = vi.fn().mockResolvedValue('msg-id');

/**
 * Stubs `(pointer: coarse)` to match only for touch. Must run before render
 * because MessageInput reads matchMedia once at mount.
 */
function stubPointer(kind: 'coarse' | 'fine') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: kind === 'coarse' && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

beforeAll(() => {
  stubPointer('fine');
});

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockSendMessage,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { messages: { sendMessage: 'messages:sendMessage' } },
}));

vi.mock('../hooks/useTriggerAutocomplete', () => ({
  useTriggerAutocomplete: () => ({
    state: { visible: false, results: [], selectedIndex: 0, position: null },
    handleInputChange: vi.fn(),
    handleKeyDown: vi.fn(() => false),
    handleSelect: vi.fn(),
    setSelectedIndex: vi.fn(),
  }),
}));

vi.mock('./FileReferenceAutocomplete', () => ({
  FileReferenceAutocomplete: () => null,
}));

vi.mock('../hooks/useChatInputFileDrop', () => ({
  useChatInputFileDrop: () => ({
    uploadJobs: [],
    isDragging: false,
    handleDragEnter: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDragOver: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));

describe('MessageInput focus on chatroom open', () => {
  beforeEach(() => {
    stubPointer('fine');
    resetPendingComposerFocusForTests();
    mockSendMessage.mockClear();
    localStorage.clear();
  });

  it('focuses the textarea on fresh mount when no pending-focus request was made (sidebar/listing open path)', () => {
    render(
      <AttachmentsProvider>
        <MessageInput chatroomId="room-opened-from-sidebar" />
      </AttachmentsProvider>
    );
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('does not focus on mount on a touch (coarse pointer) device', () => {
    stubPointer('coarse');
    render(
      <AttachmentsProvider>
        <MessageInput chatroomId="room-opened-on-touch" />
      </AttachmentsProvider>
    );
    expect(screen.getByRole('textbox')).not.toHaveFocus();
  });

  it('does not focus on a touch device even with a pending request, and drains the flag', () => {
    stubPointer('coarse');
    requestComposerFocusAfterNavigation();
    render(
      <AttachmentsProvider>
        <MessageInput chatroomId="room-opened-on-touch-with-request" />
      </AttachmentsProvider>
    );
    expect(screen.getByRole('textbox')).not.toHaveFocus();
    // Mount drained the request, so it cannot leak into a later mount.
    expect(takePendingComposerFocus()).toBe(false);
  });
});
