import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PromptRecordDialog } from './PromptRecordDialog';
import type { Message } from '../../../types/message';
import type { PromptRecord, PromptRecordView } from '../lib/promptRecordLabels';

const { sessionQuery } = vi.hoisted(() => ({ sessionQuery: vi.fn() }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: sessionQuery,
}));

/**
 * Fixed local-clock fixture. `formatTimestampFull(CAPTURED_AT)` is
 * `12th June 2026, 10:00pm` in every timezone because the Date is built from
 * local parts, so the expected strings below are literal, not formatter-derived.
 */
const CAPTURED_AT = new Date(2026, 5, 12, 22, 0, 0).getTime();
const STAMP = '12th June 2026, 10:00pm';

const SYSTEM_TEXT = 'You are the builder.\nSecond line of the captured system prompt.';
const DELIVERY_TEXT = '---MESSAGE---\n## Handoff Options\nAvailable targets: coordinator, planner';
const TEMPLATE_TEXT = '## Handoff template builder → planner\n\nWrite a plan.';

const MESSAGE: Message = {
  _id: 'message-1',
  _creationTime: CAPTURED_AT,
  type: 'handoff',
  senderRole: 'builder',
  targetRole: 'planner',
  content: 'Handoff body',
};

const BASE_RECORD: PromptRecord = {
  kind: 'record',
  messageCreatedAt: CAPTURED_AT,
  delivery: {
    role: 'builder',
    harness: 'claude-sdk',
    kind: 'cli_get_next_task',
    deliveredAt: CAPTURED_AT,
  },
  systemPrompt: {
    kind: 'captured',
    capturedAt: CAPTURED_AT,
    format: 'dedicated_system',
    harness: 'claude-sdk',
    text: SYSTEM_TEXT,
  },
  deliveryPrompt: { kind: 'captured', capturedAt: CAPTURED_AT, text: DELIVERY_TEXT },
  handoffTemplate: {
    kind: 'captured',
    capturedAt: CAPTURED_AT,
    fromRole: 'planner',
    targetRole: 'builder',
    mode: 'code',
    teamId: 'trio',
    text: TEMPLATE_TEXT,
  },
};

const NO_SYSTEM_RECORD: PromptRecord = {
  ...BASE_RECORD,
  systemPrompt: { kind: 'no_system_prompt', capturedAt: CAPTURED_AT },
  handoffTemplate: {
    kind: 'no_template',
    capturedAt: CAPTURED_AT,
    fromRole: 'planner',
    targetRole: 'builder',
    mode: 'code',
    teamId: 'trio',
  },
};

const NO_MODE_RECORD: PromptRecord = {
  ...BASE_RECORD,
  handoffTemplate: {
    kind: 'captured',
    capturedAt: CAPTURED_AT,
    fromRole: 'planner',
    targetRole: 'builder',
    teamId: 'trio',
    text: TEMPLATE_TEXT,
  },
};

function Harness({
  onOpenChange = vi.fn(),
  open: initialOpen = true,
}: {
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const finalFocusRef = useRef<HTMLElement | null>(null);
  return (
    <PromptRecordDialog
      chatroomId="room-1"
      message={MESSAGE}
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setOpen(next);
      }}
      finalFocusRef={finalFocusRef}
    />
  );
}

function renderRecord(view: PromptRecordView | undefined) {
  sessionQuery.mockReturnValue(view);
  return render(<Harness />);
}

/** `block` below `sm`, `hidden sm:block` when inactive: the class tokens are the contract. */
function paneTokens(artifact: 'system' | 'delivery' | 'template'): string[] {
  return screen
    .getByTestId(`prompt-record-pane-${artifact}`)
    .className.split(/\s+/)
    .filter(Boolean);
}

/** The record with an opener outside it, so a test can close it and open it again. */
function ReopenHarness() {
  const [open, setOpen] = useState(false);
  const finalFocusRef = useRef<HTMLElement | null>(null);
  return (
    <>
      <button type="button" data-testid="open-record" onClick={() => setOpen(true)}>
        Open record
      </button>
      <PromptRecordDialog
        chatroomId="room-1"
        message={MESSAGE}
        open={open}
        onOpenChange={setOpen}
        finalFocusRef={finalFocusRef}
      />
    </>
  );
}

const writeText = vi.fn();

beforeEach(() => {
  sessionQuery.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

describe('PromptRecordDialog', () => {
  it('shows the loading skeleton with a status role and the dialog title', () => {
    renderRecord(undefined);

    const loading = screen.getByTestId('prompt-record-loading');
    expect(loading).toHaveAttribute('role', 'status');
    expect(loading).toHaveAttribute('aria-busy', 'true');
    expect(loading).toHaveAttribute('aria-label', 'Loading prompt record');
    expect(screen.getByText('System prompt record')).toBeInTheDocument();
  });

  it('reads the record only while the record is open', () => {
    renderRecord(BASE_RECORD);
    expect(sessionQuery).toHaveBeenCalledTimes(1);
    expect(sessionQuery.mock.calls[0][1]).toEqual({
      chatroomId: 'room-1',
      messageId: 'message-1',
    });

    sessionQuery.mockClear();
    render(<Harness open={false} />);
    expect(sessionQuery).not.toHaveBeenCalled();
  });

  it('renders the three sections in fixed DOM order with verbatim text and provenance', () => {
    renderRecord(BASE_RECORD);

    expect(screen.getByTestId('prompt-record-provenance').textContent).toBe(
      'Delivered to builder · claude-sdk'
    );

    const system = screen.getByTestId('prompt-record-system');
    const delivery = screen.getByTestId('prompt-record-delivery');
    const template = screen.getByTestId('prompt-record-template');

    expect(
      system.compareDocumentPosition(delivery) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      delivery.compareDocumentPosition(template) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(screen.getByTestId('prompt-record-system-text').textContent).toBe(SYSTEM_TEXT);
    expect(screen.getByTestId('prompt-record-delivery-text').textContent).toBe(DELIVERY_TEXT);
    expect(screen.getByTestId('prompt-record-template-text').textContent).toBe(TEMPLATE_TEXT);

    expect(screen.getByTestId('prompt-record-system-meta')).toHaveTextContent(
      `Dedicated system prompt · Harness claude-sdk · Captured ${STAMP}`
    );
    expect(screen.getByTestId('prompt-record-delivery-meta')).toHaveTextContent(
      `CLI get-next-task · Captured ${STAMP}`
    );
    expect(screen.getByTestId('prompt-record-template-meta')).toHaveTextContent(
      `planner → builder · Mode code · Team trio · Captured ${STAMP}`
    );
  });

  it('omits the mode from captured template metadata when no mode was stored', () => {
    renderRecord(NO_MODE_RECORD);

    const meta = screen.getByTestId('prompt-record-template-meta');
    expect(meta).toHaveTextContent('planner → builder');
    expect(meta).not.toHaveTextContent('Mode');
    expect(meta).not.toHaveTextContent('undefined');
  });

  it('copies exactly the captured string from each section', async () => {
    renderRecord(BASE_RECORD);

    const cases = [
      ['prompt-record-system', 'Copy system prompt', SYSTEM_TEXT],
      ['prompt-record-delivery', 'Copy delivery prompt', DELIVERY_TEXT],
      ['prompt-record-template', 'Copy handoff template', TEMPLATE_TEXT],
    ] as const;

    for (const [testId, name, text] of cases) {
      const section = screen.getByTestId(testId);
      // fireEvent, not userEvent: userEvent.setup() replaces navigator.clipboard
      // with its own stub, hiding the real copy port this test observes.
      fireEvent.click(within(section).getByRole('button', { name }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(text));
    }
  });

  it('renders explicit absences with no copy control or text pane', () => {
    renderRecord(NO_SYSTEM_RECORD);

    const system = screen.getByTestId('prompt-record-system');
    expect(within(system).getByTestId('prompt-record-system-empty')).toHaveTextContent(
      'No Chatroom system prompt was sent to this agent.'
    );
    expect(within(system).getByTestId('prompt-record-system-meta')).toHaveTextContent(
      `Observed ${STAMP}`
    );
    expect(within(system).queryByTestId('prompt-record-system-text')).not.toBeInTheDocument();
    expect(within(system).queryByRole('button')).not.toBeInTheDocument();

    const template = screen.getByTestId('prompt-record-template');
    expect(within(template).getByTestId('prompt-record-template-empty')).toHaveTextContent(
      'No handoff template exists for this pair.'
    );
    expect(within(template).getByTestId('prompt-record-template-meta')).toHaveTextContent(
      `planner → builder · Mode code · Team trio · Observed ${STAMP}`
    );
    expect(within(template).queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders not_applicable without a meta line', () => {
    renderRecord({ ...BASE_RECORD, handoffTemplate: { kind: 'not_applicable' } });

    expect(screen.getByTestId('prompt-record-template-empty')).toHaveTextContent(
      'No handoff template applies to a user message.'
    );
    expect(screen.queryByTestId('prompt-record-template-meta')).not.toBeInTheDocument();
  });

  it('renders the not_captured terminal state with delivery and sent times only', () => {
    renderRecord({
      kind: 'not_captured',
      messageCreatedAt: CAPTURED_AT,
      delivery: {
        role: 'builder',
        harness: null,
        kind: 'cli_get_next_task',
        deliveredAt: CAPTURED_AT,
      },
    });

    const state = screen.getByTestId('prompt-record-state');
    expect(state).toHaveAttribute('data-state', 'not_captured');
    expect(state).toHaveTextContent('Not captured');
    expect(state).toHaveTextContent('No prompt text was saved for this message.');
    expect(
      screen.getByText(`Delivered to builder · CLI get-next-task · ${STAMP}`)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Captured/)).toBeNull();
    expect(screen.getByText(`Sent ${STAMP}`)).toBeInTheDocument();
    expect(screen.queryByTestId('prompt-record-system')).not.toBeInTheDocument();
    expect(document.querySelector('pre')).toBeNull();
  });

  it('renders the not_delivered terminal state', () => {
    renderRecord({ kind: 'not_delivered', messageCreatedAt: CAPTURED_AT });

    const state = screen.getByTestId('prompt-record-state');
    expect(state).toHaveAttribute('data-state', 'not_delivered');
    expect(state).toHaveTextContent('Not delivered to an agent');
    expect(state).toHaveTextContent('No agent received this message, so no prompt was sent.');
    expect(state).toHaveTextContent(`Sent ${STAMP}`);
  });

  it('renders the not_found terminal state without meta or retry', () => {
    renderRecord({ kind: 'not_found' });

    const state = screen.getByTestId('prompt-record-state');
    expect(state).toHaveAttribute('data-state', 'not_found');
    expect(state).toHaveTextContent('This message is no longer available.');
    expect(state).toHaveTextContent('It may have been removed from this room.');
    expect(screen.queryAllByTestId('prompt-record-state-meta')).toHaveLength(0);
    expect(screen.queryByTestId('prompt-record-retry')).not.toBeInTheDocument();
  });

  it('shows an inline alert with Retry beside it, and retry re-runs the read', async () => {
    const user = userEvent.setup();
    let shouldThrow = true;
    sessionQuery.mockImplementation(() => {
      if (shouldThrow) throw new Error('boom');
      return undefined;
    });

    render(<Harness />);

    const alert = await screen.findByRole('alert');
    expect(screen.getByTestId('prompt-record-error')).toBeInTheDocument();
    expect(alert).toHaveTextContent("Couldn't load this prompt record.");
    expect(screen.getByTestId('prompt-record-retry')).toHaveTextContent('Retry');

    shouldThrow = false;
    await user.click(screen.getByTestId('prompt-record-retry'));

    await waitFor(() => expect(screen.getByTestId('prompt-record-loading')).toBeInTheDocument());
  });

  it('closes from the header close button and unmounts the content', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    sessionQuery.mockReturnValue(BASE_RECORD);
    render(<Harness onOpenChange={onOpenChange} />);

    await user.click(screen.getByTestId('prompt-record-close'));

    await waitFor(() => expect(screen.queryByTestId('prompt-record-dialog')).toBeNull());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('closes on Escape and unmounts the content', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    sessionQuery.mockReturnValue(BASE_RECORD);
    render(<Harness onOpenChange={onOpenChange} />);

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByTestId('prompt-record-dialog')).toBeNull());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('renders the mobile switcher with one pressed segment and one visible pane', () => {
    renderRecord(BASE_RECORD);

    const switcher = screen.getByTestId('prompt-record-switcher');
    expect(switcher).toHaveAttribute('role', 'group');
    expect(switcher).toHaveAccessibleName('Prompt record artifacts');
    expect(switcher.className).toContain('sm:hidden');

    expect(within(switcher).getAllByRole('button')).toHaveLength(3);
    expect(within(switcher).getByRole('button', { name: 'System prompt' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(switcher).getByRole('button', { name: 'Task delivery prompt' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(within(switcher).getByRole('button', { name: 'Handoff template' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    expect(paneTokens('system')).toEqual(['block']);
    expect(paneTokens('delivery')).toEqual(['hidden', 'sm:block']);
    expect(paneTokens('template')).toEqual(['hidden', 'sm:block']);
  });

  it('switches the visible pane and resets the record body scroll', async () => {
    const user = userEvent.setup();
    renderRecord(BASE_RECORD);

    // jsdom has no layout, so the scroll write is observed on the element itself.
    const body = screen.getByTestId('prompt-record-body');
    let scrollTop = 900;
    Object.defineProperty(body, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    const switcher = screen.getByTestId('prompt-record-switcher');
    await user.click(within(switcher).getByRole('button', { name: 'Handoff template' }));

    expect(paneTokens('template')).toEqual(['block']);
    expect(paneTokens('system')).toEqual(['hidden', 'sm:block']);
    expect(paneTokens('delivery')).toEqual(['hidden', 'sm:block']);
    expect(within(switcher).getByRole('button', { name: 'Handoff template' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(switcher).getByRole('button', { name: 'System prompt' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(scrollTop).toBe(0);
  });

  it('starts on the system artifact after being closed on another one', async () => {
    const user = userEvent.setup();
    sessionQuery.mockReturnValue(BASE_RECORD);
    render(<ReopenHarness />);

    await user.click(screen.getByTestId('open-record'));
    const switcher = await screen.findByTestId('prompt-record-switcher');
    await user.click(within(switcher).getByRole('button', { name: 'Task delivery prompt' }));
    expect(paneTokens('delivery')).toEqual(['block']);

    await user.click(screen.getByTestId('prompt-record-close'));
    await waitFor(() => expect(screen.queryByTestId('prompt-record-dialog')).toBeNull());

    await user.click(screen.getByTestId('open-record'));
    await waitFor(() => expect(paneTokens('system')).toEqual(['block']));
    expect(paneTokens('delivery')).toEqual(['hidden', 'sm:block']);
  });

  it('renders no switcher or artifact panes outside the record state', () => {
    renderRecord({
      kind: 'not_captured',
      messageCreatedAt: CAPTURED_AT,
      delivery: {
        role: 'builder',
        harness: null,
        kind: 'cli_get_next_task',
        deliveredAt: CAPTURED_AT,
      },
    });

    expect(screen.queryByTestId('prompt-record-switcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('prompt-record-pane-system')).not.toBeInTheDocument();
    // The terminal state keeps the delivery kind and both times.
    const meta = screen.getAllByTestId('prompt-record-state-meta');
    expect(meta[0]).toHaveTextContent(`Delivered to builder · CLI get-next-task · ${STAMP}`);
    expect(meta[1]).toHaveTextContent(`Sent ${STAMP}`);
  });
});
