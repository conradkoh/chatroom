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
const C = conn('c', 'Spare account', '••••cccc');
const baseModel = 'gpt-5-mini';
const prefixedModel = `chatroom-local-ai-gateway/${baseModel}`;

function cardElement(
  connectionIds: string[],
  connections: ConnectionView[],
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>
) {
  const modelView: ModelRoutingView = {
    baseModel,
    model: prefixedModel,
    variants: [prefixedModel, `${prefixedModel}[reasoning=high]`],
    connectionIds,
  };
  const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
  return (
    <ModelPrecedenceCard
      model={modelView}
      connections={connections}
      connectionsById={connectionsById}
      onSetPrecedence={onSetPrecedence}
    />
  );
}

function renderCard(
  connectionIds: string[],
  connections: ConnectionView[],
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>
) {
  return render(cardElement(connectionIds, connections, onSetPrecedence));
}

afterEach(() => {
  cleanup();
});

describe('ModelPrecedenceCard', () => {
  it('adds the first connection to an unconfigured model through the popover', async () => {
    const onSetPrecedence = vi
      .fn()
      .mockResolvedValue({ ok: true, data: { model: baseModel, connectionIds: ['a'] } });
    renderCard([], [A, B], onSetPrecedence);

    const heading = screen.getByRole('heading', { level: 4 });
    expect(heading.textContent).toBe(prefixedModel);
    expect(heading.getAttribute('title')).toBe(prefixedModel);
    expect(screen.getByText('2 variants').getAttribute('title')).toBe(
      `${prefixedModel}, ${prefixedModel}[reasoning=high]`
    );
    expect(screen.getByText('Unconfigured')).toBeTruthy();
    expect(
      screen.getByText('Requests for this model fail until you add a connection in AI Gateway.')
    ).toBeTruthy();
    expect(screen.queryByText('Requests for this model use direct opencode-go access.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: `Add connection to ${prefixedModel}` }));
    await screen.findByText('Personal account');
    fireEvent.click(screen.getByRole('option', { name: /Personal account/ }));

    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({ model: baseModel, connectionIds: ['a'] });
    });
    await screen.findByText(`Added Personal account to ${prefixedModel}.`);
  });

  it('shows the all connections added note when every connection is in the list', () => {
    renderCard(['a'], [A], vi.fn());

    expect(screen.getByRole('list')).toBeTruthy();
    expect(screen.getByText('All connections added')).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Add connection to ${prefixedModel}` })).toBeNull();
  });

  it('syncs precedence silently when a connection is deleted without auto feedback or highlight', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = renderCard(['a', 'b', 'c'], [A, B, C], onSetPrecedence);

    rerender(cardElement(['a', 'b', 'c'], [A, B], onSetPrecedence));

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();
    expect(screen.queryByText(/Precedence order updated automatically/)).toBeNull();
  });

  it('shows no auto feedback when deleting the last connection from an unconfigured card', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = renderCard(['a'], [A], onSetPrecedence);

    rerender(cardElement(['a'], [], onSetPrecedence));

    expect(screen.getByText('Unconfigured')).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();
    expect(screen.queryByText(/Precedence order updated automatically/)).toBeNull();
  });

  it('uses prefixed accessible names and base-model precedence on configured cards', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: true,
      data: { model: baseModel, connectionIds: ['b', 'a'] },
    });
    renderCard(['a', 'b'], [A, B], onSetPrecedence);

    fireEvent.click(
      screen.getByRole('button', { name: `Move Work account up in ${prefixedModel}` })
    );
    await waitFor(() => {
      expect(onSetPrecedence).toHaveBeenCalledWith({
        model: baseModel,
        connectionIds: ['b', 'a'],
      });
    });
    await screen.findByText('Order saved');
    expect(
      screen.getByRole('button', { name: `Remove Work account from ${prefixedModel}` })
    ).toBeTruthy();
  });
});
