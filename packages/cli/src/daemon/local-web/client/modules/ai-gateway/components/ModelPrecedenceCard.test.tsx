// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApplyNotice } from '../hooks/use-precedence-order';
import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
import { ModelPrecedenceCard } from './ModelPrecedenceCard';

const conn = (id: string, label: string, maskedKey: string, enabled = true): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const A = conn('a', 'Personal account', '••••aaaa');
const B = conn('b', 'Work account', '••••bbbb');
const C = conn('c', 'Spare account', '••••cccc');
const baseModel = 'gpt-5-mini';
const prefixedModel = `chatroom-local-ai-gateway/${baseModel}`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type CardProps = React.ComponentProps<typeof ModelPrecedenceCard>;
type CardOverrides = Partial<
  Omit<CardProps, 'model' | 'connections' | 'connectionsById' | 'onSetPrecedence'>
>;

function modelViewFor(connectionIds: string[]): ModelRoutingView {
  return {
    baseModel,
    model: prefixedModel,
    variants: [prefixedModel, `${prefixedModel}[reasoning=high]`],
    connectionIds,
  };
}

function cardElement(
  connectionIds: string[],
  connections: ConnectionView[],
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>,
  overrides: CardOverrides = {}
) {
  const modelView = modelViewFor(connectionIds);
  const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
  return (
    <ModelPrecedenceCard
      model={modelView}
      connections={connections}
      connectionsById={connectionsById}
      onSetPrecedence={onSetPrecedence}
      applyInProgress={false}
      hasOtherModels
      otherModelsMatch={false}
      onApplyToAll={() => {}}
      {...overrides}
    />
  );
}

function renderCard(
  connectionIds: string[],
  connections: ConnectionView[],
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>,
  overrides: CardOverrides = {}
) {
  return render(cardElement(connectionIds, connections, onSetPrecedence, overrides));
}

function applyButton(): HTMLButtonElement {
  return screen.getByRole('button', {
    name: `Apply precedence from ${prefixedModel} to all other models`,
  }) as HTMLButtonElement;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

  it('shows Apply to all on configured cards and hides it on unconfigured cards', () => {
    renderCard(['a', 'b'], [A, B], vi.fn());

    const button = applyButton();
    expect(button.textContent).toContain('Apply to all');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-describedby')).toBeNull();
    expect(button.getAttribute('title')).toBeNull();
    expect(button.querySelector('[data-icon="copy"], svg')).toBeTruthy();

    cleanup();
    renderCard([], [A, B], vi.fn());
    expect(
      screen.queryByRole('button', {
        name: `Apply precedence from ${prefixedModel} to all other models`,
      })
    ).toBeNull();
    expect(screen.queryByText('Apply to all')).toBeNull();
  });

  it('calls onApplyToAll with the model and trigger button', () => {
    const onApplyToAll = vi.fn();
    renderCard(['a', 'b'], [A, B], vi.fn(), { onApplyToAll });

    const button = applyButton();
    fireEvent.click(button);

    expect(onApplyToAll).toHaveBeenCalledTimes(1);
    expect(onApplyToAll).toHaveBeenCalledWith(modelViewFor(['a', 'b']), button);
  });

  it('disables Apply to all with reason copy when the source order is saving', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    renderCard(['a', 'b'], [A, B], onSetPrecedence);

    fireEvent.click(
      screen.getByRole('button', { name: `Move Work account up in ${prefixedModel}` })
    );

    const button = applyButton();
    const helper = document.getElementById(`apply-helper-${baseModel}`);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('Unavailable while this model saves.');
    expect(button.getAttribute('aria-describedby')).toBe(`apply-helper-${baseModel}`);
    expect(helper?.textContent).toBe('Unavailable while this model saves.');
  });

  it('disables Apply to all with reason copy after a source save error', async () => {
    const onSetPrecedence = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'Write failed' },
    });
    renderCard(['a', 'b'], [A, B], onSetPrecedence);

    fireEvent.click(
      screen.getByRole('button', { name: `Move Work account up in ${prefixedModel}` })
    );
    await screen.findByText('Could not save order. Write failed');

    const button = applyButton();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('Fix the save error on this model first.');
    expect(document.getElementById(`apply-helper-${baseModel}`)?.textContent).toBe(
      'Fix the save error on this model first.'
    );
  });

  it('disables Apply to all when no other model exists', () => {
    renderCard(['a', 'b'], [A, B], vi.fn(), { hasOtherModels: false });

    const button = applyButton();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('No other models to update.');
    expect(document.getElementById(`apply-helper-${baseModel}`)?.textContent).toBe(
      'No other models to update.'
    );
  });

  it('disables Apply to all when all other models already match', () => {
    renderCard(['a', 'b'], [A, B], vi.fn(), { otherModelsMatch: true });

    const button = applyButton();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('All other models already match.');
    expect(document.getElementById(`apply-helper-${baseModel}`)?.textContent).toBe(
      'All other models already match.'
    );
  });

  it('uses the disabled reason priority order', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = renderCard(['a', 'b'], [A, B], onSetPrecedence, {
      applyInProgress: true,
      hasOtherModels: false,
      otherModelsMatch: true,
    });
    expect(applyButton().getAttribute('title')).toBe('Apply in progress.');
    expect(document.getElementById(`apply-helper-${baseModel}`)?.textContent).toBe(
      'Apply in progress.'
    );

    rerender(
      cardElement(['a', 'b'], [A, B], onSetPrecedence, {
        hasOtherModels: false,
        otherModelsMatch: true,
      })
    );
    expect(applyButton().getAttribute('title')).toBe('No other models to update.');
  });

  it('shows applied feedback from applyNotice without automatic bump feedback and clears after 3000ms', () => {
    vi.useFakeTimers();
    const onSetPrecedence = vi.fn();
    const { rerender } = renderCard(['a', 'b'], [A, B], onSetPrecedence);

    rerender(
      cardElement(['b', 'a'], [A, B], onSetPrecedence, {
        applyNotice: { nonce: 1, sourceModel: prefixedModel },
      })
    );

    expect(screen.getByText(`Precedence applied from ${prefixedModel}`)).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();
    expect(screen.queryByText(/Precedence order updated automatically/)).toBeNull();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Work account'),
      expect.stringContaining('Personal account'),
    ]);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByText(`Precedence applied from ${prefixedModel}`)).toBeNull();
  });

  it('shows applied feedback on a newly configured target card', () => {
    const onSetPrecedence = vi.fn();
    const notice: ApplyNotice = { nonce: 2, sourceModel: prefixedModel };
    const { rerender } = renderCard([], [A, B], onSetPrecedence);

    rerender(cardElement(['a', 'b'], [A, B], onSetPrecedence, { applyNotice: notice }));

    expect(screen.getByRole('list')).toBeTruthy();
    expect(screen.getByText(`Precedence applied from ${prefixedModel}`)).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();
  });

  it('disables editor and add controls while apply is in progress', () => {
    const onSetPrecedence = vi.fn();
    const { rerender } = renderCard(['a', 'b'], [A, B, C], onSetPrecedence, {
      applyInProgress: true,
    });

    expect((screen.getByRole('list') as HTMLElement).getAttribute('aria-disabled')).toBe('true');
    expect(
      (
        screen.getByRole('button', {
          name: `Move Work account up in ${prefixedModel}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: `Remove Personal account from ${prefixedModel}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: `Add connection to ${prefixedModel}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    rerender(cardElement([], [A, B], onSetPrecedence, { applyInProgress: true }));
    expect(
      (
        screen.getByRole('button', {
          name: `Add connection to ${prefixedModel}`,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it('passes the heading ref and keeps the heading focusable programmatically', () => {
    const onHeadingRef = vi.fn();
    renderCard(['a'], [A], vi.fn(), { onHeadingRef });

    const heading = screen.getByRole('heading', { level: 4 });
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(onHeadingRef).toHaveBeenCalledWith(heading);
  });
});
