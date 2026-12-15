// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
import { ModelPrecedenceCard } from './ModelPrecedenceCard';

const conn = (id: string, label: string, maskedKey: string): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const A = conn('a', 'Personal account', '••••aaaa');
const B = conn('b', 'Work account', '••••bbbb');
const model = 'gpt-5-mini';

function renderCard(
  connectionIds: string[],
  connections: ConnectionView[],
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>
) {
  const modelView: ModelRoutingView = {
    model,
    variants: [model],
    connectionIds,
  };
  const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
  return render(
    <ModelPrecedenceCard
      model={modelView}
      connections={connections}
      connectionsById={connectionsById}
      onSetPrecedence={onSetPrecedence}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('ModelPrecedenceCard', () => {
  it('adds the first connection to an unconfigured model through the popover', async () => {
    const onSetPrecedence = vi
      .fn()
      .mockResolvedValue({ ok: true, data: { model, connectionIds: ['a'] } });
    renderCard([], [A, B], onSetPrecedence);

    expect(screen.getByText('Unconfigured')).toBeTruthy();
    expect(screen.getByText('Requests for this model use direct opencode-go access.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `Add connection to ${model}` }));
    await screen.findByText('Personal account');
    fireEvent.click(screen.getByRole('option', { name: /Personal account/ }));

    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({ model, connectionIds: ['a'] });
    });
    await screen.findByText(`Added Personal account to ${model}.`);
  });

  it('shows the all connections added note when every connection is in the list', () => {
    renderCard(['a'], [A], vi.fn());

    expect(screen.getByRole('list')).toBeTruthy();
    expect(screen.getByText('All connections added')).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Add connection to ${model}` })).toBeNull();
  });
});
