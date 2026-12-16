// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceApplyAck,
  PrecedenceApplyInput,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
import { ModelPrecedencePanel } from './ModelPrecedencePanel';

const conn = (id: string, label: string, maskedKey: string, enabled = true): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const A = conn('a', 'Personal account', '••••aaaa');
const B = conn('b', 'Work account', '••••bbbb', false);
const C = conn('c', 'Spare account', '••••cccc');
const CONNECTIONS = [A, B, C];

function model(baseModel: string, connectionIds: string[], variants?: string[]): ModelRoutingView {
  const prefixed = `chatroom-local-ai-gateway/${baseModel}`;
  return {
    baseModel,
    model: prefixed,
    variants: variants ?? [prefixed],
    connectionIds,
  };
}

const M1 = model(
  'm1',
  ['a', 'b'],
  ['chatroom-local-ai-gateway/m1', 'chatroom-local-ai-gateway/m1[reasoning=high]']
);
const M2 = model('m2', ['c']);
const M3 = model('m3', []);
const M4 = model('m4', ['a', 'b']);
const MODELS = [M1, M2, M3, M4];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type PanelOptions = {
  filter?: string;
  warning?: string;
  isLoading?: boolean;
  isError?: boolean;
  error?: Error | null;
  isFetching?: boolean;
  connections?: ConnectionView[];
  onSetPrecedence?: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>;
  onApplyPrecedence?: (input: PrecedenceApplyInput) => Promise<PrecedenceApplyAck>;
  mutateModelsOnSuccess?: boolean;
};

function renderPanel(initialModels: ModelRoutingView[], options: PanelOptions = {}) {
  const connections = options.connections ?? CONNECTIONS;
  const onSetPrecedence = options.onSetPrecedence ?? vi.fn();
  const onApplyPrecedence =
    options.onApplyPrecedence ??
    vi.fn(async (): Promise<PrecedenceApplyAck> => ({
      ok: true,
      data: { sourceBaseModel: 'm1', updatedBaseModels: [] },
    }));

  function Harness() {
    const [models, setModels] = useState(initialModels);
    const [filter, setFilter] = useState(options.filter ?? '');
    const connectionsById = useMemo(
      () => new Map(connections.map((connection) => [connection.id, connection])),
      [connections]
    );
    const handleApply = async (input: PrecedenceApplyInput): Promise<PrecedenceApplyAck> => {
      const ack = await onApplyPrecedence(input);
      if (ack.ok && options.mutateModelsOnSuccess !== false) {
        const updated = new Set(ack.data.updatedBaseModels);
        setModels((current) =>
          current.map((entry) =>
            updated.has(entry.baseModel)
              ? { ...entry, connectionIds: [...input.sourceConnectionIds] }
              : entry
          )
        );
      }
      return ack;
    };
    return (
      <ModelPrecedencePanel
        models={models}
        warning={options.warning}
        isLoading={options.isLoading ?? false}
        isError={options.isError ?? false}
        error={options.error ?? null}
        isFetching={options.isFetching ?? false}
        onRetryModels={() => {}}
        filter={filter}
        onFilterChange={setFilter}
        connections={connections}
        connectionsById={connectionsById}
        onSetPrecedence={onSetPrecedence}
        onApplyPrecedence={handleApply}
      />
    );
  }

  const result = render(<Harness />);
  return { ...result, onSetPrecedence, onApplyPrecedence };
}

function prefixed(baseModel: string): string {
  return `chatroom-local-ai-gateway/${baseModel}`;
}

function applyButtonFor(baseModel: string): HTMLButtonElement {
  return screen.getByRole('button', {
    name: `Apply precedence from ${prefixed(baseModel)} to all other models`,
  }) as HTMLButtonElement;
}

function cardFor(baseModel: string): HTMLElement {
  const heading = screen.getByRole('heading', {
    level: 4,
    name: prefixed(baseModel),
    hidden: true,
  });
  const card = heading.closest('div.flex.flex-col.gap-3');
  if (!card) throw new Error(`Card not found for ${baseModel}`);
  return card as HTMLElement;
}

async function openM1Dialog(): Promise<HTMLElement> {
  fireEvent.click(applyButtonFor('m1'));
  return await screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ModelPrecedencePanel apply to all', () => {
  it('shows Apply to all only on configured cards', () => {
    renderPanel(MODELS);

    expect(applyButtonFor('m1').textContent).toContain('Apply to all');
    expect(applyButtonFor('m2')).toBeTruthy();
    expect(applyButtonFor('m4')).toBeTruthy();
    expect(applyButtonFor('m1').textContent).toContain('Apply to all');
    expect(applyButtonFor('m2').textContent).toContain('Apply to all');
    expect(applyButtonFor('m4').textContent).toContain('Apply to all');
    expect(
      screen.queryByRole('button', {
        name: `Apply precedence from ${prefixed('m3')} to all other models`,
      })
    ).toBeNull();
    expect(within(cardFor('m3')).queryByText('Apply to all')).toBeNull();
  });

  it('renders no Apply action in loading, error, empty, and filter no-match states', () => {
    renderPanel(MODELS, { isLoading: true });
    expect(screen.getByLabelText('Loading models')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Apply precedence from/ })).toHaveLength(0);
    cleanup();

    renderPanel(MODELS, { isError: true, error: new Error('Catalog request failed.') });
    expect(screen.getByText("Couldn't load models")).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Apply precedence from/ })).toHaveLength(0);
    cleanup();

    renderPanel([], { warning: 'Catalog unavailable' });
    expect(screen.getByText('Catalog unavailable')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Apply precedence from/ })).toHaveLength(0);
    cleanup();

    renderPanel(MODELS, { filter: 'zzz' });
    expect(screen.getByText('No models match "zzz".')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Apply precedence from/ })).toHaveLength(0);
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
  });

  it('keeps Apply action available with a catalog warning and loaded models', () => {
    renderPanel(MODELS, { warning: 'Some catalog models failed to load.' });
    expect(applyButtonFor('m1').disabled).toBe(false);
  });

  it('disables Apply to all with exact reason copy for source saving and source error', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    renderPanel(MODELS, { onSetPrecedence });

    fireEvent.click(
      screen.getByRole('button', { name: `Move Work account up in ${prefixed('m1')}` })
    );
    const saving = applyButtonFor('m1');
    expect(saving.disabled).toBe(true);
    expect(saving.title).toBe('Unavailable while this model saves.');
    expect(saving.getAttribute('aria-describedby')).toBe('apply-helper-m1');
    expect(document.getElementById('apply-helper-m1')?.textContent).toBe(
      'Unavailable while this model saves.'
    );
    expect(applyButtonFor('m2').disabled).toBe(false);
    cleanup();

    const failing = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'Write failed' },
    });
    renderPanel(MODELS, { onSetPrecedence: failing });
    fireEvent.click(
      screen.getByRole('button', { name: `Move Work account up in ${prefixed('m1')}` })
    );
    await screen.findByText('Could not save order. Write failed');
    const errorButton = applyButtonFor('m1');
    expect(errorButton.disabled).toBe(true);
    expect(errorButton.title).toBe('Fix the save error on this model first.');
    expect(errorButton.getAttribute('aria-describedby')).toBe('apply-helper-m1');
    expect(document.getElementById('apply-helper-m1')?.textContent).toBe(
      'Fix the save error on this model first.'
    );
    expect(applyButtonFor('m2').disabled).toBe(false);
  });

  it('disables Apply to all when no other model exists or all other models match', () => {
    renderPanel([M1], { filter: 'm1' });
    const single = applyButtonFor('m1');
    expect(single.disabled).toBe(true);
    expect(single.title).toBe('No other models to update.');
    expect(document.getElementById('apply-helper-m1')?.textContent).toBe(
      'No other models to update.'
    );
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
    cleanup();

    renderPanel([M1, M4]);
    for (const baseModel of ['m1', 'm4']) {
      const button = applyButtonFor(baseModel);
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('All other models already match.');
      expect(document.getElementById(`apply-helper-${baseModel}`)?.textContent).toBe(
        'All other models already match.'
      );
    }
  });

  it('opens a confirmation dialog with source model, full-catalog counts, and focused Cancel', async () => {
    const { onApplyPrecedence } = renderPanel(MODELS);

    const dialog = await openM1Dialog();
    expect(within(dialog).getByText('Apply precedence to all models?')).toBeTruthy();
    const description = within(dialog).getByText(/Copy the saved connection order from/);
    expect(description.textContent?.replace(/\s+/g, ' ')).toContain(
      'Copy the saved connection order from chatroom-local-ai-gateway/m1. The source model stays unchanged. This includes models hidden by the filter and copies disabled connections unchanged. This cannot be undone.'
    );
    const source = within(dialog).getByText(prefixed('m1'));
    expect(source.className).toContain('font-mono');
    expect(source.className).toContain('break-all');
    expect(within(dialog).getByText('2 models will change.')).toBeTruthy();
    const counts = within(dialog).getByRole('list');
    expect(
      within(counts)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '1 already configured model will be overwritten.',
      '1 unconfigured model will be configured.',
      '1 model already matches and will be skipped.',
    ]);
    expect(within(dialog).getByText('Apply to 2 models')).toBeTruthy();
    const primary = within(dialog).getByRole('button', {
      name: 'Apply precedence to 2 models',
    }) as HTMLButtonElement;
    expect(primary.disabled).toBe(false);
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    expect(onApplyPrecedence).not.toHaveBeenCalled();
  });

  it('uses plural and zero counts correctly and wraps long source model names', async () => {
    const longBaseModel = `model-${'x'.repeat(76)}`;
    const longModel = model(longBaseModel, ['a']);
    const unconfigured = model('other-model', []);
    renderPanel([longModel, unconfigured]);

    fireEvent.click(
      screen.getByRole('button', {
        name: `Apply precedence from ${prefixed(longBaseModel)} to all other models`,
      })
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('1 model will change.')).toBeTruthy();
    const counts = within(dialog).getByRole('list');
    expect(
      within(counts)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '0 already configured models will be overwritten.',
      '1 unconfigured model will be configured.',
    ]);
    const source = within(dialog).getByText(prefixed(longBaseModel));
    expect(source.className).toContain('font-mono');
    expect(source.className).toContain('break-all');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    cleanup();

    renderPanel([M2, M1, M3, M4]);
    fireEvent.click(applyButtonFor('m2'));
    const m2Dialog = await screen.findByRole('dialog');
    expect(within(m2Dialog).getByText('3 models will change.')).toBeTruthy();
    expect(
      within(within(m2Dialog).getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '2 already configured models will be overwritten.',
      '1 unconfigured model will be configured.',
    ]);
  });

  it('cancels on Cancel, Escape, close button, and outside click with focus restoration', async () => {
    const { onApplyPrecedence } = renderPanel(MODELS);

    // Cancel button
    await openM1Dialog();
    let dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(applyButtonFor('m1')));

    // Escape
    await openM1Dialog();
    dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    );
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(applyButtonFor('m1')));

    // Close X
    await openM1Dialog();
    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(applyButtonFor('m1')));

    // Outside click
    await openM1Dialog();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
    fireEvent.pointerDown(overlay);
    fireEvent.mouseDown(overlay);
    fireEvent.click(overlay);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(applyButtonFor('m1')));

    expect(onApplyPrecedence).not.toHaveBeenCalled();
  });

  it('uses the full catalog for filter scope, note text, dialog counts, and confirm payload', async () => {
    const { onApplyPrecedence, onSetPrecedence } = renderPanel(MODELS, { filter: 'm1' });

    expect(
      screen.getByText('Showing 1 of 4 models. Apply to all includes every model in the catalog.')
    ).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: prefixed('m1') })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 4, name: prefixed('m2') })).toBeNull();
    expect(applyButtonFor('m1').disabled).toBe(false);

    const dialog = await openM1Dialog();
    expect(within(dialog).getByText('2 models will change.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 2 models' }));
    await waitFor(() => {
      expect(onApplyPrecedence).toHaveBeenCalledTimes(1);
    });
    expect(onApplyPrecedence).toHaveBeenCalledWith({
      sourceBaseModel: 'm1',
      sourceConnectionIds: ['a', 'b'],
      targetBaseModels: ['m2', 'm3'],
    });
    expect(onSetPrecedence).not.toHaveBeenCalled();
  });

  it('shows pending dialog and panel lock, then success feedback, target timelines, and focus', async () => {
    const pending = deferred<PrecedenceApplyAck>();
    const onApplyPrecedence = vi.fn().mockReturnValue(pending.promise);
    const failingSet = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { code: 'internal_error', message: 'Write failed' } });

    renderPanel(MODELS, {
      onApplyPrecedence,
      onSetPrecedence: failingSet,
    });
    fireEvent.click(
      screen.getByRole('button', { name: `Remove Spare account from ${prefixed('m2')}` })
    );
    await screen.findByText('Could not save order. Write failed');
    expect(applyButtonFor('m2').title).toBe('Fix the save error on this model first.');

    const dialog = await openM1Dialog();
    const confirm = within(dialog).getByRole('button', { name: 'Apply precedence to 2 models' });
    fireEvent.click(confirm);

    await waitFor(() => expect(onApplyPrecedence).toHaveBeenCalledTimes(1));
    expect(onApplyPrecedence).toHaveBeenCalledWith({
      sourceBaseModel: 'm1',
      sourceConnectionIds: ['a', 'b'],
      targetBaseModels: ['m2', 'm3'],
    });

    expect(screen.getByRole('dialog')).toBeTruthy();
    const pendingPrimary = within(dialog).getByRole('button', {
      name: 'Applying precedence to all models',
    }) as HTMLButtonElement;
    expect(pendingPrimary.disabled).toBe(true);
    expect(pendingPrimary.textContent).toContain('Applying…');
    expect(pendingPrimary.querySelector('svg')).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(within(dialog).queryByRole('button', { name: 'Close dialog' })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    const pendingOverlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
    fireEvent.pointerDown(pendingOverlay);
    fireEvent.mouseDown(pendingOverlay);
    fireEvent.click(pendingOverlay);
    expect(screen.getByRole('dialog')).toBeTruthy();

    const pendingText = screen.getByText('Applying to 2 models…');
    expect(pendingText.closest('[role="status"]')).not.toBeNull();
    expect(pendingText.parentElement?.querySelector('svg')).toBeTruthy();

    const applyButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Apply precedence from"]')
    );
    expect(applyButtons).toHaveLength(3);
    for (const button of applyButtons) {
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('Apply in progress.');
      const helperId = button.getAttribute('aria-describedby');
      expect(helperId).toBeTruthy();
      expect(document.getElementById(helperId ?? '')?.textContent).toBe('Apply in progress.');
    }
    expect(
      within(cardFor('m2')).getByRole('button', {
        name: `Remove Spare account from ${prefixed('m2')}`,
        hidden: true,
      })
    ).toBeTruthy();
    expect(
      (
        within(cardFor('m2')).getByRole('button', {
          name: `Remove Spare account from ${prefixed('m2')}`,
          hidden: true,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        within(cardFor('m2')).getByRole('button', {
          name: 'Retry',
          hidden: true,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        within(cardFor('m3')).getByRole('button', {
          name: `Add connection to ${prefixed('m3')}`,
          hidden: true,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        within(cardFor('m1')).getByRole('button', {
          name: `Move Work account up in ${prefixed('m1')}`,
          hidden: true,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    vi.useFakeTimers();
    await act(async () => {
      pending.resolve({
        ok: true,
        data: { sourceBaseModel: 'm1', updatedBaseModels: ['m2', 'm3'] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    const successText = screen.getByText(
      'Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.'
    );
    expect(successText.closest('[role="status"]')).not.toBeNull();
    expect(successText.parentElement?.querySelector('svg')).toBeTruthy();

    const appliedTexts = screen.getAllByText(
      'Precedence applied from chatroom-local-ai-gateway/m1'
    );
    expect(appliedTexts).toHaveLength(2);
    for (const applied of appliedTexts) {
      expect(applied.closest('[role="status"]')).toBeNull();
      expect(applied.closest('[aria-live]')).toBeNull();
    }
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(screen.queryByText(/Precedence order updated automatically/)).toBeNull();
    expect(within(cardFor('m1')).queryByText(/Precedence applied from/)).toBeNull();
    expect(within(cardFor('m4')).queryByText(/Precedence applied from/)).toBeNull();
    expect(within(cardFor('m1')).getByText('Personal account')).toBeTruthy();
    expect(within(cardFor('m2')).getByText('Personal account')).toBeTruthy();
    expect(within(cardFor('m2')).getByText('Work account')).toBeTruthy();
    expect(within(cardFor('m3')).getByText('Personal account')).toBeTruthy();
    expect(applyButtonFor('m1').disabled).toBe(true);
    expect(applyButtonFor('m1').title).toBe('All other models already match.');

    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 4, name: prefixed('m1') })
    );

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(
      screen.getAllByText('Precedence applied from chatroom-local-ai-gateway/m1')
    ).toHaveLength(2);
    expect(
      screen.getByText('Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.')
    ).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(
      screen.queryAllByText('Precedence applied from chatroom-local-ai-gateway/m1')
    ).toHaveLength(0);
    expect(
      screen.getByText('Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.')
    ).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(
      screen.queryByText('Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.')
    ).toBeNull();
  });

  it('shows new order with no applied feedback when the filter is cleared within the notice window', async () => {
    const pending = deferred<PrecedenceApplyAck>();
    const onApplyPrecedence = vi.fn().mockReturnValue(pending.promise);
    renderPanel(MODELS, { filter: 'm1', onApplyPrecedence });

    const dialog = await openM1Dialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 2 models' }));
    await waitFor(() => expect(onApplyPrecedence).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    await act(async () => {
      pending.resolve({
        ok: true,
        data: { sourceBaseModel: 'm1', updatedBaseModels: ['m2', 'm3'] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText('Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.')
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 4, name: prefixed('m2') })).toBeNull();

    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: '' } });

    expect(screen.getByRole('heading', { level: 4, name: prefixed('m2') })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: prefixed('m3') })).toBeTruthy();
    expect(
      within(cardFor('m2'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(
      within(cardFor('m3'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(screen.queryAllByText(/Precedence applied from/)).toHaveLength(0);
  });

  it('shows no stale applied feedback for a target hidden and re-shown within the notice window', async () => {
    const pending = deferred<PrecedenceApplyAck>();
    const onApplyPrecedence = vi.fn().mockReturnValue(pending.promise);
    renderPanel(MODELS, { onApplyPrecedence });

    const dialog = await openM1Dialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 2 models' }));
    await waitFor(() => expect(onApplyPrecedence).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    await act(async () => {
      pending.resolve({
        ok: true,
        data: { sourceBaseModel: 'm1', updatedBaseModels: ['m2', 'm3'] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getAllByText('Precedence applied from chatroom-local-ai-gateway/m1')
    ).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'm1' } });
    expect(screen.queryByRole('heading', { level: 4, name: prefixed('m2') })).toBeNull();

    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: '' } });

    expect(
      within(cardFor('m2'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(
      within(cardFor('m3'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      expect.stringContaining('Personal account'),
      expect.stringContaining('Work account'),
    ]);
    expect(screen.queryAllByText(/Precedence applied from/)).toHaveLength(0);
  });

  it('shows an error on failure, keeps targets unchanged, and retries the same plan', async () => {
    const second = deferred<PrecedenceApplyAck>();
    const onApplyPrecedence = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Store locked' },
      })
      .mockReturnValueOnce(second.promise);
    const { onSetPrecedence } = renderPanel(MODELS, { onApplyPrecedence });

    const dialog = await openM1Dialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 2 models' }));

    const errorText = await screen.findByText(
      'Could not apply precedence from chatroom-local-ai-gateway/m1. Store locked'
    );
    expect(errorText.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onApplyPrecedence).toHaveBeenCalledTimes(1);
    expect(onApplyPrecedence).toHaveBeenCalledWith({
      sourceBaseModel: 'm1',
      sourceConnectionIds: ['a', 'b'],
      targetBaseModels: ['m2', 'm3'],
    });
    expect(onSetPrecedence).not.toHaveBeenCalled();
    expect(within(cardFor('m2')).getByText('Spare account')).toBeTruthy();
    expect(within(cardFor('m3')).getByText('Unconfigured')).toBeTruthy();
    expect(screen.queryByText(/Precedence applied from/)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(applyButtonFor('m1')));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onApplyPrecedence).toHaveBeenCalledTimes(2));
    expect(onApplyPrecedence).toHaveBeenLastCalledWith({
      sourceBaseModel: 'm1',
      sourceConnectionIds: ['a', 'b'],
      targetBaseModels: ['m2', 'm3'],
    });
    expect(screen.getByText('Applying to 2 models…')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((applyButtonFor('m1') as HTMLButtonElement).disabled).toBe(true);
    expect(applyButtonFor('m1').title).toBe('Apply in progress.');

    await act(async () => {
      second.resolve({
        ok: true,
        data: { sourceBaseModel: 'm1', updatedBaseModels: ['m2', 'm3'] },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await screen.findByText('Applied precedence from chatroom-local-ai-gateway/m1 to 2 models.');
    expect(within(cardFor('m2')).getByText('Personal account')).toBeTruthy();
    expect(within(cardFor('m3')).getByText('Personal account')).toBeTruthy();
    expect(
      screen.getAllByText('Precedence applied from chatroom-local-ai-gateway/m1')
    ).toHaveLength(2);
  });
});
