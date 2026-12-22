import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TimelineHandoffDetailsDialog } from './TimelineHandoffDetailsDialog';
import { AttachmentsProvider } from '../../attachments';
import { PromptAvailabilityProvider } from '../../features/prompt-record/context/PromptAvailabilityContext';
import type { Message } from '../../types/message';

const { mockQuery, sessionQuery } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  sessionQuery: vi.fn(() => undefined),
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: mockQuery }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1', vi.fn()],
  useSessionQuery: sessionQuery,
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const MESSAGE: Message = {
  _id: 'handoff-1',
  _creationTime: 1_000,
  type: 'handoff',
  senderRole: 'builder',
  targetRole: 'planner',
  content: 'Handoff content',
};

const USER_TARGET_MESSAGE: Message = { ...MESSAGE, targetRole: 'user' };

function Harness({
  message = MESSAGE,
  onOpenChange = vi.fn(),
}: {
  message?: Message;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(true);
  const finalFocusRef = useRef<HTMLElement | null>(null);
  return (
    <AttachmentsProvider>
      <PromptAvailabilityProvider chatroomId="room-1">
        <TimelineHandoffDetailsDialog
          message={message}
          chatroomId="room-1"
          open={open}
          onOpenChange={(next) => {
            onOpenChange(next);
            setOpen(next);
          }}
          finalFocusRef={finalFocusRef}
        />
      </PromptAvailabilityProvider>
    </AttachmentsProvider>
  );
}

beforeEach(() => {
  mockQuery.mockReset();
  sessionQuery.mockReset();
  sessionQuery.mockReturnValue(undefined);
});

describe('TimelineHandoffDetailsDialog prompt record control', () => {
  it('renders no control when the availability query returns nothing, and keeps the body', async () => {
    mockQuery.mockResolvedValue({ messageIds: [] });
    render(<Harness />);

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('timeline-handoff-prompt-record')).not.toBeInTheDocument();
    expect(screen.getByTestId('timeline-handoff-dialog-body')).toBeInTheDocument();
  });

  it('shows the control after confirmation', async () => {
    mockQuery.mockResolvedValue({ messageIds: [MESSAGE._id] });
    render(<Harness />);

    const container = await screen.findByTestId('timeline-handoff-prompt-record');
    expect(within(container).getByRole('button', { name: 'View system prompt' })).toBeVisible();
  });

  it('opens the record without closing the details dialog', async () => {
    mockQuery.mockResolvedValue({ messageIds: [MESSAGE._id] });
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);

    fireEvent.click(await screen.findByRole('button', { name: 'View system prompt' }));

    expect(screen.getByTestId('prompt-record-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('timeline-handoff-dialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes only the record and leaves the details dialog open', async () => {
    mockQuery.mockResolvedValue({ messageIds: [MESSAGE._id] });
    render(<Harness />);

    fireEvent.click(await screen.findByRole('button', { name: 'View system prompt' }));
    expect(screen.getByTestId('prompt-record-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('prompt-record-close'));

    await waitFor(() => expect(screen.queryByTestId('prompt-record-dialog')).toBeNull());
    expect(screen.getByTestId('timeline-handoff-dialog')).toBeInTheDocument();
  });

  it('never shows the control on a user-target row even if the query would confirm it', async () => {
    mockQuery.mockResolvedValue({ messageIds: [USER_TARGET_MESSAGE._id] });
    render(<Harness message={USER_TARGET_MESSAGE} />);

    await waitFor(() =>
      expect(screen.getByTestId('timeline-handoff-dialog-body')).toBeInTheDocument()
    );
    expect(screen.queryByTestId('timeline-handoff-prompt-record')).not.toBeInTheDocument();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('TimelineHandoffDetailsDialog rich text body region', () => {
  it('R7-S5 Nested bodies add no second focus stop inside an outer region', async () => {
    mockQuery.mockResolvedValue({ messageIds: [] });
    render(<Harness />);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(screen.getByTestId('timeline-handoff-dialog-body')).toBeInTheDocument()
    );

    const regions = within(dialog).getAllByRole('region');
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveAccessibleName('Handoff content');
  });
});
