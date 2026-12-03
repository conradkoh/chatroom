import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BATCH_SIZE,
  PromptAvailabilityProvider,
  usePromptAvailability,
} from './PromptAvailabilityContext';

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: mockQuery }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1', vi.fn()],
  useSessionQuery: vi.fn(() => undefined),
}));

function Harness({
  ids,
  chatroomId,
  nextIds,
}: {
  ids: readonly string[];
  chatroomId: string;
  nextIds?: readonly string[];
}) {
  const { deliveredIds, requestDeliveredCheck } = usePromptAvailability();
  useEffect(() => {
    requestDeliveredCheck(ids);
  }, [ids, requestDeliveredCheck, chatroomId]);
  return (
    <div>
      <div data-testid="delivered">{[...deliveredIds].sort().join(',')}</div>
      <button type="button" onClick={() => requestDeliveredCheck(ids)}>
        ask-again
      </button>
      {nextIds ? (
        <button type="button" onClick={() => requestDeliveredCheck(nextIds)}>
          ask-next
        </button>
      ) : null}
    </div>
  );
}

function renderProvider(
  props: { ids: readonly string[]; chatroomId: string; nextIds?: readonly string[] },
  delivered: ReadonlySet<string>
) {
  mockQuery.mockImplementation(async (_ref: unknown, args: { messageIds: string[] }) => ({
    messageIds: args.messageIds.filter((messageId) => delivered.has(messageId)),
  }));
  return render(
    <PromptAvailabilityProvider chatroomId={props.chatroomId}>
      <Harness {...props} />
    </PromptAvailabilityProvider>
  );
}

function requestedBatches(): string[][] {
  return mockQuery.mock.calls.map((call) => (call[1] as { messageIds: string[] }).messageIds);
}

describe('PromptAvailabilityProvider', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ messageIds: [] });
  });

  it('batches at most eight unresolved ids and records only delivered ids', async () => {
    const delivered = new Set(['m-1', 'm-5', 'm-9']);
    const ids = Array.from({ length: 9 }, (_, index) => `m-${index + 1}`);
    renderProvider({ ids, chatroomId: 'room-1' }, delivered);

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2));

    const batches = requestedBatches();
    expect(batches.every((batch) => batch.length <= BATCH_SIZE)).toBe(true);
    expect(batches.flat().sort()).toEqual([...ids].sort());
    expect(screen.getByTestId('delivered')).toHaveTextContent('m-1,m-5,m-9');
  });

  it('keeps the children rendered and the delivered set unchanged when a batch rejects', async () => {
    mockQuery.mockRejectedValue(new Error('boom'));
    render(
      <PromptAvailabilityProvider chatroomId="room-1">
        <Harness ids={['a', 'b']} chatroomId="room-1" />
      </PromptAvailabilityProvider>
    );

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('delivered')).toHaveTextContent('');
    expect(screen.getByTestId('delivered')).toBeInTheDocument();
  });

  it('does not re-request ids that were already resolved', async () => {
    renderProvider({ ids: ['a', 'b'], chatroomId: 'room-1' }, new Set(['a']));

    await waitFor(() => expect(screen.getByTestId('delivered')).toHaveTextContent('a'));
    const callsAfterFirstResponse = mockQuery.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'ask-again' }));
    await waitFor(() => expect(screen.getByTestId('delivered')).toHaveTextContent('a'));

    expect(mockQuery.mock.calls.length).toBe(callsAfterFirstResponse);
  });

  it('leaves the rendered output unchanged when every id in a batch is absent', async () => {
    renderProvider({ ids: ['a', 'b'], chatroomId: 'room-1', nextIds: ['c', 'd'] }, new Set());

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1));
    const firstOutput = screen.getByTestId('delivered').textContent;

    fireEvent.click(screen.getByRole('button', { name: 'ask-next' }));
    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2));

    expect(firstOutput).toBe('');
    expect(screen.getByTestId('delivered').textContent).toBe(firstOutput);
  });

  it('starts empty after a remount, so the previous room in-flight batch cannot leak', async () => {
    let resolveOldRoom!: (value: { messageIds: string[] }) => void;
    mockQuery.mockReturnValue(
      new Promise((resolve) => {
        resolveOldRoom = resolve;
      })
    );

    const { rerender } = render(
      <PromptAvailabilityProvider key="room-1" chatroomId="room-1">
        <Harness ids={['old']} chatroomId="room-1" />
      </PromptAvailabilityProvider>
    );
    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1));

    mockQuery.mockResolvedValue({ messageIds: [] });
    rerender(
      <PromptAvailabilityProvider key="room-2" chatroomId="room-2">
        <Harness ids={['new']} chatroomId="room-2" />
      </PromptAvailabilityProvider>
    );

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2));
    expect((mockQuery.mock.calls[1][1] as { chatroomId: string }).chatroomId).toBe('room-2');

    // The old room's batch resolves late; the new provider's set must stay empty.
    await act(async () => {
      resolveOldRoom({ messageIds: ['old'] });
    });

    expect(screen.getByTestId('delivered').textContent).toBe('');
  });
});
