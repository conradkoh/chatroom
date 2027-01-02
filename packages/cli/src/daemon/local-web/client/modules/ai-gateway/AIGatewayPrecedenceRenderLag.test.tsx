// @vitest-environment jsdom
/**
 * Regression test for the precedence apply render-order invariant.
 *
 * The success banner and the per-card applied notice must not commit while a
 * target card still shows the old order. After an apply, the new order and the
 * applied feedback commit together.
 *
 * This test records every DOM mutation state through the apply, so the
 * intermediate state is asserted without depending on scheduler timing.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AIGatewayPage } from './AIGatewayPage';
import type * as AIGatewayApi from './api';
import type {
  AIGatewayEventHandlers,
  ConnectionView,
  GatewaySnapshot,
  ModelRoutingView,
} from './schemas';

const api = vi.hoisted(() => ({
  fetchAIGatewaySnapshot: vi.fn(),
  fetchAIGatewayModels: vi.fn(),
  createAIGatewayConnection: vi.fn(),
  renameAIGatewayConnection: vi.fn(),
  replaceAIGatewayConnectionKey: vi.fn(),
  setAIGatewayConnectionEnabled: vi.fn(),
  deleteAIGatewayConnection: vi.fn(),
  checkAIGatewayConnectionKey: vi.fn(),
  setAIGatewayPrecedence: vi.fn(),
  applyAIGatewayPrecedence: vi.fn(),
  subscribeAIGatewayEvents: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof AIGatewayApi>();
  return {
    ...actual,
    fetchAIGatewaySnapshot: api.fetchAIGatewaySnapshot,
    fetchAIGatewayModels: api.fetchAIGatewayModels,
    createAIGatewayConnection: api.createAIGatewayConnection,
    renameAIGatewayConnection: api.renameAIGatewayConnection,
    replaceAIGatewayConnectionKey: api.replaceAIGatewayConnectionKey,
    setAIGatewayConnectionEnabled: api.setAIGatewayConnectionEnabled,
    deleteAIGatewayConnection: api.deleteAIGatewayConnection,
    checkAIGatewayConnectionKey: api.checkAIGatewayConnectionKey,
    setAIGatewayPrecedence: api.setAIGatewayPrecedence,
    applyAIGatewayPrecedence: api.applyAIGatewayPrecedence,
    subscribeAIGatewayEvents: api.subscribeAIGatewayEvents,
  };
});

const conn = (id: string, label: string, maskedKey: string): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const personal = conn('c1', 'Personal account', '••••abcd');
const work = conn('c2', 'Work account', '••••wxyz');

const GLOBAL = 'Applied precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to 1 model.';
const SOURCE_HEADING = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
const TARGET_HEADING = 'chatroom-local-ai-gateway/gpt-5-mini';

const sourceModel: ModelRoutingView = {
  baseModel: 'deepseek-v4.1-flash',
  model: SOURCE_HEADING,
  variants: [SOURCE_HEADING],
  connectionIds: ['c2', 'c1'],
};
const targetModel: ModelRoutingView = {
  baseModel: 'gpt-5-mini',
  model: TARGET_HEADING,
  variants: [TARGET_HEADING],
  connectionIds: ['c1'],
};

function snapshot(): GatewaySnapshot {
  return {
    gateway: { state: 'ready', port: 41234 },
    enabled: true,
    connections: [personal, work],
    statuses: [
      { connectionId: 'c1', health: 'ready' },
      { connectionId: 'c2', health: 'ready' },
    ],
    failoverEvents: [],
    traffic: {
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    },
    keyRotations: { total: 0, recent: [] },
    keyChecks: [],
  };
}

function targetCard(): HTMLElement | null {
  const heading = screen.queryByRole('heading', { level: 4, name: TARGET_HEADING });
  if (!heading) return null;
  return heading.closest<HTMLElement>('div.flex.flex-col.gap-3');
}

function rowTexts(card: HTMLElement): string[] {
  return within(card)
    .queryAllByRole('listitem')
    .map((row) => row.textContent ?? '');
}

function targetCardRows(): string[] {
  const card = targetCard();
  if (!card) throw new Error(`Target card not found for ${TARGET_HEADING}`);
  return rowTexts(card);
}

const SETTLED_ROW_LABELS = ['Work account', 'Personal account'];

function hasSettledOrder(rows: string[]): boolean {
  return (
    rows.length === SETTLED_ROW_LABELS.length &&
    SETTLED_ROW_LABELS.every((label, index) => rows[index]?.includes(label) === true)
  );
}

interface Probe {
  banner: boolean;
  notice: boolean;
  rows: string[];
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.subscribeAIGatewayEvents.mockImplementation((_handlers: AIGatewayEventHandlers) => () => {});
  api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: snapshot() });
  api.fetchAIGatewayModels.mockResolvedValue({
    ok: true,
    data: { models: [sourceModel, targetModel] },
  });
  api.applyAIGatewayPrecedence.mockResolvedValue({
    ok: true,
    data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5-mini'] },
  });
});

afterEach(() => {
  cleanup();
});

describe('apply precedence render order', () => {
  it('commits the success banner with the new target card order', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AIGatewayPage />
      </QueryClientProvider>
    );
    await screen.findByText('Gateway ready');
    await screen.findByText(TARGET_HEADING);

    expect(targetCardRows()).toEqual(['1Personal account']);

    const probes: Probe[] = [];
    const record = () => {
      const card = targetCard();
      if (!card) return;
      probes.push({
        banner: screen.queryByText(GLOBAL) !== null,
        notice:
          screen.queryByText(
            'Precedence applied from chatroom-local-ai-gateway/deepseek-v4.1-flash'
          ) !== null,
        rows: rowTexts(card),
      });
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    fireEvent.click(
      screen.getByRole('button', {
        name: `Apply precedence from ${SOURCE_HEADING} to all other models`,
      })
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 1 model' }));

    await waitFor(() => {
      expect(targetCardRows()).toEqual([
        expect.stringContaining('Work account'),
        expect.stringContaining('Personal account'),
      ]);
    });
    observer.disconnect();

    const stale = probes.filter(
      (probe) => (probe.banner || probe.notice) && !hasSettledOrder(probe.rows)
    );
    // The success banner and the card applied notice never commit with the old order.
    expect(stale.length).toBe(0);
    expect(probes.some((probe) => probe.banner && hasSettledOrder(probe.rows))).toBe(true);
  });
});
