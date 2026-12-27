// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AIGatewayPage } from './AIGatewayPage';
import type * as AIGatewayApi from './api';
import type {
  AIGatewayEventHandlers,
  ConnectionStatusView,
  ConnectionView,
  FailoverEventView,
  GatewaySnapshot,
  KeyCheckEntryView,
  KeyRotationEventView,
  ModelRoutingView,
  TrafficEntryView,
  TrafficSummaryView,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const conn = (id: string, label: string, maskedKey: string, enabled = true): ConnectionView => ({
  id,
  label,
  maskedKey,
  enabled,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const personal = conn('c1', 'Personal account', '••••abcd');
const work = conn('c2', 'Work account', '••••wxyz', false);

const modelDeepseek: ModelRoutingView = {
  baseModel: 'deepseek-v4.1-flash',
  model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
  variants: [
    'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    'chatroom-local-ai-gateway/deepseek-v4.1-flash[reasoning=high]',
  ],
  connectionIds: ['c1'],
};
const modelGpt: ModelRoutingView = {
  baseModel: 'gpt-5-mini',
  model: 'chatroom-local-ai-gateway/gpt-5-mini',
  variants: ['chatroom-local-ai-gateway/gpt-5-mini'],
  connectionIds: [],
};

const eventOne: FailoverEventView = {
  id: 'e1',
  at: '2026-01-02T03:04:05.000Z',
  model: 'deepseek-v4.1-flash',
  sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
  fromConnectionId: 'c1',
  fromLabel: 'Personal account',
  toConnectionId: 'c2',
  toLabel: 'Work account',
  kind: 'rate_limit',
};

const zeroTrafficSummary: TrafficSummaryView = {
  total: 0,
  firstAttemptSuccess: 0,
  failoverSuccess: 0,
  failed: 0,
};

function makeTrafficEntry(id: string, overrides: Partial<TrafficEntryView> = {}): TrafficEntryView {
  return {
    id,
    at: '2026-01-02T03:04:05.000Z',
    model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    outcome: 'success',
    attempts: [],
    httpStatus: 200,
    latencyMs: 842,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<GatewaySnapshot> = {}): GatewaySnapshot {
  return {
    gateway: { state: 'ready', port: 41234 },
    enabled: true,
    connections: [personal],
    statuses: [{ connectionId: 'c1', health: 'ready' }],
    failoverEvents: [],
    traffic: {
      summary: zeroTrafficSummary,
      recent: [],
    },
    keyRotations: { total: 0, recent: [] },
    keyChecks: [],
    ...overrides,
  };
}

function makeKeyCheck(
  connectionId: string,
  overrides: Partial<KeyCheckEntryView> = {}
): KeyCheckEntryView {
  return {
    connectionId,
    status: 'valid',
    startedAt: '2026-01-02T03:04:04.000Z',
    checkedAt: '2026-01-02T03:04:05.000Z',
    httpStatus: 200,
    reason: 'Key accepted',
    ...overrides,
  };
}

function connectionRow(label: string): HTMLElement {
  const button = screen.getByRole('button', { name: new RegExp(`key for ${label}$`) });
  const row = button.closest('div.p-3');
  if (!row) throw new Error(`Connection row not found for ${label}`);
  return row as HTMLElement;
}

function makeRotationEvent(
  id: string,
  overrides: Partial<KeyRotationEventView> = {}
): KeyRotationEventView {
  return {
    id,
    at: '2026-01-02T03:04:05.000Z',
    model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
    connectionId: 'c1',
    connectionLabel: 'Personal account',
    failureKind: 'rate_limit',
    retryTargetConnectionId: 'c2',
    retryTargetLabel: 'Work account',
    outcome: 'success',
    ...overrides,
  };
}

function rotationRows(): HTMLElement[] {
  const list = screen.getByRole('list', { name: 'Recent key rotations' });
  return within(list)
    .getAllByRole('listitem')
    .filter((child): child is HTMLElement => child instanceof HTMLElement);
}

function liveRegions(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('section.mx-auto > p.sr-only[role="status"]')
  );
}

function summarySection(): HTMLElement {
  const heading = screen.getByRole('heading', { name: 'Gateway traffic' });
  const section = heading.closest('section');
  if (!section) throw new Error('Traffic summary section not found');
  return section;
}

function counterValue(label: string): string | null {
  const term = within(summarySection()).getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? null;
}

function trafficRows(list: HTMLElement): HTMLElement[] {
  return Array.from(list.children).filter((child): child is HTMLElement => child.tagName === 'LI');
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AIGatewayPage />
    </QueryClientProvider>
  );
}

let latestHandlers: AIGatewayEventHandlers | undefined;

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  latestHandlers = undefined;
  api.subscribeAIGatewayEvents.mockImplementation((handlers: AIGatewayEventHandlers) => {
    latestHandlers = handlers;
    return () => {};
  });
  api.fetchAIGatewayModels.mockResolvedValue({
    ok: true,
    data: { models: [modelDeepseek, modelGpt] },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function waitForReady() {
  await screen.findByText('Gateway ready');
}

async function openDialogFromHeading() {
  fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
  const dialog = await screen.findByRole('dialog');
  return dialog;
}

describe('AIGatewayPage states', () => {
  it('shows the loading skeleton while the snapshot is pending', async () => {
    const pending = deferred<{ ok: true; data: GatewaySnapshot }>();
    api.fetchAIGatewaySnapshot.mockReturnValue(pending.promise);
    renderPage();

    const loading = screen.getByLabelText('Loading AI Gateway');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
    expect(screen.queryByRole('button', { name: /key for/ })).toBeNull();

    pending.resolve({ ok: true, data: makeSnapshot() });
    await waitFor(async () => {
      await waitForReady();
    });
  });

  it('does not focus the heading on initial load', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    expect(screen.getByRole('heading', { name: 'AI Gateway' })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('shows snapshot error with Retry and recovers', async () => {
    const retry = deferred<{ ok: true; data: GatewaySnapshot }>();
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Socket unavailable' },
      })
      .mockReturnValueOnce(retry.promise);
    renderPage();

    await screen.findByText("Couldn't load AI Gateway");
    expect(screen.getByText('Socket unavailable')).toBeTruthy();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
    const retryButton = screen.getByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load AI Gateway");

    fireEvent.click(retryButton);
    const retrying = await screen.findByRole('button', { name: 'Retrying…' });
    expect((retrying as HTMLButtonElement).disabled).toBe(true);

    retry.resolve({ ok: true, data: makeSnapshot() });
    await waitForReady();
  });

  it('shows the gateway error variant with cause and Retry', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'error', message: 'EADDRINUSE' } }),
    });
    renderPage();

    await screen.findByRole('heading', { name: 'Gateway unavailable' });
    expect(screen.getByText('EADDRINUSE')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
  });

  it('shows the gateway stopped variant with the restart message', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'stopped' } }),
    });
    renderPage();

    await screen.findByRole('heading', { name: 'Gateway stopped' });
    expect(
      screen.getByText('The AI Gateway is not running. Restart the daemon to start it.')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
  });

  it('hides cached traffic and rotations in gateway error and stopped states', async () => {
    const traffic = {
      summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
      recent: [makeTrafficEntry('t1')],
    };
    const keyRotations = {
      total: 1,
      recent: [makeRotationEvent('r1')],
    };

    api.fetchAIGatewaySnapshot.mockResolvedValueOnce({
      ok: true,
      data: makeSnapshot({
        gateway: { state: 'error', message: 'EADDRINUSE' },
        traffic,
        keyRotations,
      }),
    });
    const errorRender = renderPage();
    await screen.findByRole('heading', { name: 'Gateway unavailable' });
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
    errorRender.unmount();

    api.fetchAIGatewaySnapshot.mockResolvedValueOnce({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'stopped' }, traffic, keyRotations }),
    });
    renderPage();
    await screen.findByRole('heading', { name: 'Gateway stopped' });
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
  });

  it('shows the disabled empty state with exactly one Add action and hides gateway sections', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ enabled: false, connections: [], statuses: [] }),
    });
    renderPage();

    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    expect(screen.getByRole('heading', { name: 'AI Gateway' })).toBeTruthy();
    expect(
      screen.getByText(
        'No connections yet. The AI Gateway turns on when you save your first opencode-go connection. Add a connection to enable chatroom-local-ai-gateway models; opencode-go models stay direct.'
      )
    ).toBeTruthy();
    const addButtons = screen.getAllByRole('button', { name: 'Add connection' });
    expect(addButtons).toHaveLength(1);
    expect(screen.queryByText('Gateway ready')).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: /key for/ })).toBeNull();
    expect(screen.queryByText('Connections')).toBeNull();
    expect(screen.queryByText('Model precedence')).toBeNull();
    expect(screen.queryByText('Recent failover events')).toBeNull();
    expect(api.fetchAIGatewayModels).not.toHaveBeenCalled();

    fireEvent.click(addButtons[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('Add connection', { selector: 'h2, h3, [data-slot="dialog-title"]' })
    ).toBeTruthy();
    expect(within(dialog).getByLabelText('Label')).toBeTruthy();
    expect(within(dialog).getByLabelText('API key')).toBeTruthy();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay?.className).toContain('bg-chatroom-bg-primary/60');
    expect(overlay?.className).not.toContain('bg-black');
  });

  it('renders zero traffic counters and the empty recent traffic state', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    const section = summarySection();
    expect(section.querySelector('dl')).toBeTruthy();
    expect(counterValue('Total requests')).toBe('0');
    expect(counterValue('First-attempt success')).toBe('0');
    expect(counterValue('Failover success')).toBe('0');
    expect(counterValue('Failed requests')).toBe('0');
    expect(
      within(section).getByText('Current daemon run only. Direct opencode-go traffic is not shown.')
    ).toBeTruthy();

    expect(screen.getByText('Recent traffic')).toBeTruthy();
    expect(screen.getByText('Latest 100 requests, newest first.')).toBeTruthy();
    expect(screen.getByText('No gateway requests yet.')).toBeTruthy();
    expect(
      screen.getByText(
        'Requests appear here when a session uses a chatroom-local-ai-gateway/<model> model. Direct opencode-go traffic does not go through the gateway and is not shown.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
  });

  it('renders populated traffic newest first with fields, outcomes, attempts, and failure kind', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        traffic: {
          summary: { total: 5, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 4 },
          recent: [
            makeTrafficEntry('t1', {
              sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
              attempts: [
                {
                  connectionId: 'c1',
                  label: 'Personal account',
                  kind: 'rate_limit',
                  status: 429,
                },
                { connectionId: 'c2', label: 'Work account', status: 200 },
              ],
            }),
            makeTrafficEntry('t2', {
              outcome: 'all_failed',
              failureKind: 'quota',
              httpStatus: 503,
              latencyMs: 405,
              attempts: [
                {
                  connectionId: 'c1',
                  label: 'Personal account',
                  kind: 'rate_limit',
                  status: 429,
                },
                { connectionId: 'c2', label: 'Work account', kind: 'quota', status: 429 },
              ],
            }),
            makeTrafficEntry('t3', {
              outcome: 'unconfigured',
              httpStatus: 400,
              latencyMs: 12,
            }),
            makeTrafficEntry('t4', {
              outcome: 'client_error',
              httpStatus: 422,
              latencyMs: 50,
            }),
            makeTrafficEntry('t5', {
              outcome: 'aborted',
              httpStatus: undefined,
              latencyMs: 30,
            }),
          ],
        },
      }),
    });
    renderPage();
    await waitForReady();

    expect(counterValue('Total requests')).toBe('5');
    expect(counterValue('First-attempt success')).toBe('1');
    expect(counterValue('Failover success')).toBe('0');
    expect(counterValue('Failed requests')).toBe('4');

    const list = screen.getByRole('list', { name: 'Recent gateway traffic' });
    expect(list.getAttribute('tabindex')).toBe('0');
    const rows = trafficRows(list);
    expect(rows).toHaveLength(5);

    const first = rows[0]!;
    expect(first.textContent).toContain('842 ms');
    expect(first.textContent).toContain('HTTP 200');
    expect(first.textContent).toContain('Success');
    expect(first.textContent).toContain('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(first.textContent).toContain('Session 9f2a1c3d');
    expect(first.textContent).toContain('1. Personal account');
    expect(first.textContent).toContain('Rate limit');
    expect(first.textContent).toContain('HTTP 429');
    expect(first.textContent).toContain('2. Work account');
    expect(document.body.textContent).not.toContain('9f2a1c3d-aaaa-bbbb-cccc-000000000000');

    const second = rows[1]!;
    expect(second.textContent).toContain('Failed');
    expect(second.textContent).toContain('Failure: Quota exhausted');
    expect(second.textContent).toContain('HTTP 503');

    const third = rows[2]!;
    expect(third.textContent).toContain('Unconfigured');
    expect(third.querySelector('ol')).toBeNull();

    expect(rows[3]?.textContent).toContain('Client error');
    expect(rows[4]?.textContent).toContain('Client cancelled');
  });

  it('renders the ready layout with connections, statuses, models, and events', async () => {
    const cooling: ConnectionStatusView = {
      connectionId: 'c3',
      health: 'cooling_down',
      lastFailureKind: 'rate_limit',
      lastFailureReason: 'Too many requests',
      lastFailureAt: '2026-01-02T03:04:05.000Z',
      cooldownUntil: '2026-01-02T03:09:05.000Z',
    };
    const errorStatus: ConnectionStatusView = {
      connectionId: 'c2',
      health: 'error',
      lastFailureKind: 'auth',
      lastFailureReason: 'Invalid key',
      lastFailureAt: '2026-01-02T03:04:05.000Z',
    };
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work, conn('c3', 'Spare account', '••••1234')],
        statuses: [{ connectionId: 'c1', health: 'ready' }, errorStatus, cooling],
        failoverEvents: [eventOne],
      }),
    });
    renderPage();
    await waitForReady();

    expect(screen.getAllByText('Personal account').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Work account').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('••••abcd')).toBeTruthy();
    expect(screen.getByText('••••wxyz')).toBeTruthy();
    expect(screen.getByText('127.0.0.1:41234')).toBeTruthy();
    expect(screen.getAllByText('Ready').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Error')).toBeTruthy();
    expect(screen.getByText(/Cooling down until/)).toBeTruthy();
    await screen.findByText('Unconfigured');
    expect(
      screen.getByText('Requests for this model fail until you add a connection in AI Gateway.')
    ).toBeTruthy();
    expect(
      screen.getAllByText('chatroom-local-ai-gateway/deepseek-v4.1-flash').length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('chatroom-local-ai-gateway/gpt-5-mini')).toBeTruthy();
    expect(screen.getByText('2 variants')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add connection' })).toBeTruthy();
    expect(screen.getByText('Connections')).toBeTruthy();
    expect(screen.getByText('Model precedence')).toBeTruthy();
    expect(screen.getByText('Gateway traffic')).toBeTruthy();
    expect(screen.getByText('Recent traffic')).toBeTruthy();
    expect(screen.getByText('Recent failover events')).toBeTruthy();

    const eventsList = screen.getByRole('list', { name: 'Recent failover events' });
    expect(within(eventsList).getByText('Session 9f2a1c3d')).toBeTruthy();
    expect(within(eventsList).getByText('Rate limit')).toBeTruthy();
    expect(within(eventsList).getByText('Personal account')).toBeTruthy();
    expect(within(eventsList).getByText('Work account')).toBeTruthy();
  });
});

describe('AIGatewayPage connection management', () => {
  it('validates add fields inline and keeps input values', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    const dialog = await openDialogFromHeading();
    const form = within(dialog);
    const submit = form.getByRole('button', { name: 'Add connection' });
    fireEvent.click(submit);

    await form.findByText('Enter a label.');
    expect(form.getByText('Enter an API key.')).toBeTruthy();
    const labelInput = form.getByLabelText('Label') as HTMLInputElement;
    const keyInput = form.getByLabelText('API key') as HTMLInputElement;
    expect(labelInput.value).toBe('');
    expect(keyInput.value).toBe('');

    fireEvent.change(labelInput, { target: { value: ' personal account ' } });
    fireEvent.change(keyInput, { target: { value: 'sk-test-key' } });
    fireEvent.click(submit);

    await form.findByText('A connection with this label already exists.');
    expect(labelInput.value).toBe(' personal account ');
    expect(keyInput.value).toBe('sk-test-key');
  });

  it('maps server field validation errors inline and keeps typed values', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.createAIGatewayConnection.mockResolvedValue({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Invalid input',
        details: { field: 'apiKey', message: 'Key is invalid.' },
      },
    });
    renderPage();
    await waitForReady();

    const dialog = await openDialogFromHeading();
    const form = within(dialog);
    const labelInput = form.getByLabelText('Label') as HTMLInputElement;
    const keyInput = form.getByLabelText('API key') as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'New account' } });
    fireEvent.change(keyInput, { target: { value: 'raw-key-123' } });
    fireEvent.click(form.getByRole('button', { name: 'Add connection' }));

    await form.findByText('Key is invalid.');
    expect(labelInput.value).toBe('New account');
    expect(keyInput.value).toBe('raw-key-123');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(form.queryByText(/Could not save connection/)).toBeNull();
  });

  it('keeps the dialog and input on save failure', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.createAIGatewayConnection.mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'Disk full' },
    });
    renderPage();
    await waitForReady();

    const dialog = await openDialogFromHeading();
    const form = within(dialog);
    const labelInput = form.getByLabelText('Label') as HTMLInputElement;
    const keyInput = form.getByLabelText('API key') as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'New account' } });
    fireEvent.change(keyInput, { target: { value: 'raw-key-123' } });
    fireEvent.click(form.getByRole('button', { name: 'Add connection' }));

    await form.findByText('Could not save connection. Disk full');
    expect(labelInput.value).toBe('New account');
    expect(keyInput.value).toBe('raw-key-123');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Could not save connection. Disk full').getAttribute('role')).toBe(
      'alert'
    );
  });

  it('shows pending add state, closes on success, adds the row, and announces it', async () => {
    const pending = deferred<{ ok: true; data: ConnectionView }>();
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.createAIGatewayConnection.mockReturnValue(pending.promise);
    renderPage();
    await waitForReady();

    const dialog = await openDialogFromHeading();
    const form = within(dialog);
    const labelInput = form.getByLabelText('Label') as HTMLInputElement;
    const keyInput = form.getByLabelText('API key') as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'New account' } });
    fireEvent.change(keyInput, { target: { value: 'raw-key-123' } });
    fireEvent.click(form.getByRole('button', { name: 'Add connection' }));

    const adding = await form.findByRole('button', { name: 'Adding…' });
    expect((adding as HTMLButtonElement).disabled).toBe(true);
    expect(labelInput.disabled).toBe(true);
    expect(keyInput.disabled).toBe(true);
    expect((form.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.createAIGatewayConnection).toHaveBeenCalledWith({
      label: 'New account',
      apiKey: 'raw-key-123',
    });

    pending.resolve({
      ok: true,
      data: conn('c2', 'New account', '••••-123'),
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByText('New account')).toBeTruthy();
    expect(screen.getByText('••••-123')).toBeTruthy();
    expect(screen.getByText('New account added.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('raw-key-123');
  });

  it('renames a connection with prefill, validation, failure preservation, and success', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.renameAIGatewayConnection
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Write failed' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: conn('c1', 'Work account', '••••abcd'),
      });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    expect(form.getByText('Rename connection')).toBeTruthy();
    const labelInput = form.getByLabelText('Label') as HTMLInputElement;
    expect(labelInput.value).toBe('Personal account');
    await waitFor(() => {
      expect(document.activeElement).toBe(labelInput);
      expect(labelInput.selectionStart).toBe(0);
      expect(labelInput.selectionEnd).toBe('Personal account'.length);
    });

    fireEvent.change(labelInput, { target: { value: '' } });
    fireEvent.click(form.getByRole('button', { name: 'Save label' }));
    await form.findByText('Enter a label.');

    fireEvent.change(labelInput, { target: { value: 'Work account' } });
    fireEvent.click(form.getByRole('button', { name: 'Save label' }));
    await form.findByText('Could not save connection. Write failed');
    expect(labelInput.value).toBe('Work account');

    fireEvent.click(form.getByRole('button', { name: 'Save label' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.renameAIGatewayConnection).toHaveBeenLastCalledWith({
      id: 'c1',
      label: 'Work account',
    });
    expect(screen.getAllByText('Work account').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Work account renamed.')).toBeTruthy();
  });

  it('replaces a key with mask description, validation, no raw key, and success', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.replaceAIGatewayConnectionKey.mockResolvedValue({
      ok: true,
      data: conn('c1', 'Personal account', '••••9876'),
    });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    expect(form.getByText('Replace API key')).toBeTruthy();
    expect(form.getByText(/The current key/).textContent).toContain('••••abcd');

    fireEvent.click(form.getByRole('button', { name: 'Replace key' }));
    await form.findByText('Enter an API key.');

    const rawKey = 'sk-replacement-secret-9876';
    const keyInput = form.getByLabelText('API key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: rawKey } });
    fireEvent.click(form.getByRole('button', { name: 'Replace key' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.replaceAIGatewayConnectionKey).toHaveBeenCalledWith({
      id: 'c1',
      apiKey: rawKey,
    });
    expect(screen.getByText('••••9876')).toBeTruthy();
    expect(screen.queryByText(rawKey)).toBeNull();
    expect(document.body.innerHTML).not.toContain(rawKey);
    expect(screen.getByText('API key replaced for Personal account.')).toBeTruthy();
  });

  it('toggles enablement with pending state and announces success', async () => {
    const pending = deferred<{ ok: true; data: ConnectionView }>();
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.setAIGatewayConnectionEnabled.mockReturnValue(pending.promise);
    renderPage();
    await waitForReady();

    const toggle = screen.getByRole('switch', { name: 'Enable connection Personal account' });
    fireEvent.click(toggle);
    expect(api.setAIGatewayConnectionEnabled).toHaveBeenCalledWith({ id: 'c1', enabled: false });
    expect(screen.getByText('Saving…')).toBeTruthy();
    const pendingToggle = screen.getByRole('switch', {
      name: 'Enable connection Personal account',
    }) as HTMLButtonElement;
    expect(pendingToggle.getAttribute('aria-disabled')).toBe('true');

    pending.resolve({ ok: true, data: conn('c1', 'Personal account', '••••abcd', false) });
    await waitFor(() => {
      expect(screen.getAllByText('Disabled').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText('Personal account disabled.')).toBeTruthy();
    expect(screen.getByText('Gateway ready')).toBeTruthy();
    expect(screen.getByText('Gateway traffic')).toBeTruthy();
    expect(screen.queryByText('AI Gateway is off')).toBeNull();
  });

  it('reverts a failed toggle, shows a row alert, and retries', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.setAIGatewayConnectionEnabled
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Connection failed.' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: conn('c1', 'Personal account', '••••abcd', false),
      });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getByRole('switch', { name: 'Enable connection Personal account' }));

    await screen.findByText('Could not disable "Personal account". Connection failed.');
    expect(
      screen
        .getByRole('switch', { name: 'Enable connection Personal account' })
        .getAttribute('aria-checked')
    ).toBe('true');
    expect(screen.getAllByText('Enabled').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(api.setAIGatewayConnectionEnabled).toHaveBeenCalledTimes(2);
    expect(api.setAIGatewayConnectionEnabled).toHaveBeenLastCalledWith({
      id: 'c1',
      enabled: false,
    });
    await waitFor(() => {
      expect(screen.getAllByText('Disabled').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByText(/Could not disable/)).toBeNull();
    expect(screen.getByText('Personal account disabled.')).toBeTruthy();
  });

  it('confirms delete with focus on Cancel, failure handling, last-row focus, and success', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    const deletePending = deferred<{
      ok: false;
      error: { code: 'internal_error'; message: string };
    }>();
    api.deleteAIGatewayConnection
      .mockReturnValueOnce(deletePending.promise)
      .mockResolvedValueOnce({ ok: true, data: { deleted: true } });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete "Personal account"?')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'This removes the connection from every model precedence list, deletes the stored key, and turns off the AI Gateway. chatroom-local-ai-gateway models will be hidden and saved gateway selections will fail. opencode-go models stay direct. This cannot be undone.'
      )
    ).toBeTruthy();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancel);
    });

    fireEvent.click(cancel);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.deleteAIGatewayConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.deleteAIGatewayConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete connection' }));

    const deleting = await within(dialog).findByRole('button', { name: 'Deleting…' });
    expect((deleting as HTMLButtonElement).disabled).toBe(true);
    expect(
      (within(dialog).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled
    ).toBe(true);

    deletePending.resolve({
      ok: false,
      error: { code: 'internal_error', message: 'Database locked' },
    });
    await within(dialog).findByText('Could not delete connection. Database locked');
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete connection' }));
    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.queryByText('Gateway ready')).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(screen.getByText('Personal account deleted.')).toBeTruthy();
    const heading = screen.getByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(api.deleteAIGatewayConnection).toHaveBeenCalledTimes(2);
  });

  it('keeps the gateway enabled when deleting a non-last connection', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
      }),
    });
    api.deleteAIGatewayConnection.mockResolvedValue({ ok: true, data: { deleted: true } });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/turns off the AI Gateway/)).toBeNull();
    expect(
      within(dialog).getByText(
        'This removes the connection from every model precedence list and deletes the stored key. This cannot be undone.'
      )
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete connection' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.deleteAIGatewayConnection).toHaveBeenCalledWith({ id: 'c1' });
    expect(screen.getByText('Gateway ready')).toBeTruthy();
    expect(screen.getByText('Gateway traffic')).toBeTruthy();
    expect(screen.queryByText('AI Gateway is off')).toBeNull();
    expect(screen.queryAllByText('Personal account')).toHaveLength(0);
  });

  it('enables the page live after saving the first connection', async () => {
    const newConnection = conn('c1', 'Personal account', '••••abcd');
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ enabled: false, connections: [], statuses: [] }),
      })
      .mockResolvedValue({
        ok: true,
        data: makeSnapshot({
          enabled: true,
          connections: [newConnection],
          statuses: [{ connectionId: 'c1', health: 'ready' }],
        }),
      });
    api.createAIGatewayConnection.mockResolvedValue({ ok: true, data: newConnection });
    renderPage();
    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    expect(api.fetchAIGatewayModels).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    fireEvent.change(form.getByLabelText('Label'), { target: { value: 'Personal account' } });
    fireEvent.change(form.getByLabelText('API key'), { target: { value: 'sk-first-key' } });
    fireEvent.click(form.getByRole('button', { name: 'Add connection' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await screen.findByText('Gateway ready');
    expect(screen.queryByText('AI Gateway is off')).toBeNull();
    expect(screen.getByText('Gateway traffic')).toBeTruthy();
    expect(screen.getByText('Recent traffic')).toBeTruthy();
    expect(screen.getByText('No gateway requests yet.')).toBeTruthy();
    await waitFor(() => {
      expect(api.fetchAIGatewayModels).toHaveBeenCalled();
    });

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await waitFor(() => {
      expect(api.fetchAIGatewaySnapshot).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('Gateway ready')).toBeTruthy();
    expect(screen.getByText('Connections')).toBeTruthy();
  });
});

describe('AIGatewayPage model precedence states', () => {
  it('shows models loading, error with retry, empty warning, and filter states', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    const modelsPending = deferred<{ ok: true; data: { models: ModelRoutingView[] } }>();
    api.fetchAIGatewayModels.mockReturnValueOnce(modelsPending.promise);
    renderPage();
    await waitForReady();

    const loading = screen.getByLabelText('Loading models');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    modelsPending.resolve({ ok: true, data: { models: [modelDeepseek, modelGpt] } });
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');
  });

  it('shows models error with retrying state and recovers on Retry', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    const retry = deferred<{ ok: true; data: { models: ModelRoutingView[] } }>();
    api.fetchAIGatewayModels
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Catalog request failed.' },
      })
      .mockReturnValueOnce(retry.promise);
    renderPage();
    await screen.findByText("Couldn't load models");
    expect(screen.getByText('Catalog request failed.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const retrying = await screen.findByRole('button', { name: 'Retrying…' });
    expect((retrying as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      retry.resolve({ ok: true, data: { models: [modelDeepseek] } });
    });
    await screen.findByText('chatroom-local-ai-gateway/deepseek-v4.1-flash');
  });

  it('shows empty models with warning and Retry', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.fetchAIGatewayModels.mockResolvedValue({
      ok: true,
      data: { models: [], warning: 'Catalog unavailable' },
    });
    renderPage();
    await screen.findByText('No opencode-go models are mirrored for chatroom-local-ai-gateway.');
    expect(screen.getByText('Catalog unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('filters models by prefixed label or base id and clears the filter', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');

    const filter = screen.getByRole('searchbox', { name: 'Filter models' }) as HTMLInputElement;
    expect(filter.type).toBe('search');

    fireEvent.change(filter, { target: { value: 'chatroom' } });
    expect(screen.getByText('chatroom-local-ai-gateway/deepseek-v4.1-flash')).toBeTruthy();
    expect(screen.getByText('chatroom-local-ai-gateway/gpt-5-mini')).toBeTruthy();

    fireEvent.change(filter, { target: { value: 'gpt-5-mini' } });
    expect(screen.getByText('chatroom-local-ai-gateway/gpt-5-mini')).toBeTruthy();
    expect(screen.queryByText('chatroom-local-ai-gateway/deepseek-v4.1-flash')).toBeNull();

    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(screen.getByText('No models match "zzz".')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');
    expect(screen.getByText('chatroom-local-ai-gateway/deepseek-v4.1-flash')).toBeTruthy();
    expect(filter.value).toBe('');
  });

  it('saves precedence with the base model id and updates the matching card', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    api.setAIGatewayPrecedence.mockResolvedValue({
      ok: true,
      data: { model: 'gpt-5-mini', connectionIds: ['c1'] },
    });
    renderPage();
    await waitForReady();
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Add connection to chatroom-local-ai-gateway/gpt-5-mini',
      })
    );
    fireEvent.click(await screen.findByRole('option', { name: /Personal account/ }));

    await waitFor(() => {
      expect(api.setAIGatewayPrecedence).toHaveBeenCalledWith({
        model: 'gpt-5-mini',
        connectionIds: ['c1'],
      });
    });
    await screen.findByText('Added Personal account to chatroom-local-ai-gateway/gpt-5-mini.');
    expect(
      screen.getByRole('button', {
        name: 'Move Personal account up in chatroom-local-ai-gateway/gpt-5-mini',
      })
    ).toBeTruthy();
  });

  it('refreshes precedence live after configChanged, shows auto feedback, and lets manual reorder win', async () => {
    const prefixedModel = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
    const initialModel: ModelRoutingView = {
      ...modelDeepseek,
      connectionIds: ['c1', 'c2'],
    };
    api.fetchAIGatewayModels
      .mockResolvedValueOnce({ ok: true, data: { models: [initialModel] } })
      .mockResolvedValue({
        ok: true,
        data: { models: [{ ...initialModel, connectionIds: ['c2', 'c1'] }] },
      });
    api.setAIGatewayPrecedence.mockResolvedValue({
      ok: true,
      data: { model: 'deepseek-v4.1-flash', connectionIds: ['c1', 'c2'] },
    });
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
      }),
    });
    renderPage();
    await waitForReady();

    const precedenceList = await screen.findByRole('list');
    await waitFor(() => {
      const rows = within(precedenceList).getAllByRole('listitem');
      expect(rows[0]?.textContent).toContain('Personal account');
      expect(rows[1]?.textContent).toContain('Work account');
    });

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });

    await waitFor(() => {
      const rows = within(precedenceList).getAllByRole('listitem');
      expect(rows[0]?.textContent).toContain('Work account');
      expect(rows[1]?.textContent).toContain('Personal account');
      expect(rows[1]?.getAttribute('data-auto-moved')).toBe('true');
      expect(rows[1]?.className).toContain('bg-chatroom-bg-hover');
    });
    expect(screen.getByText('Order updated automatically')).toBeTruthy();
    expect(
      screen.getByText(`Precedence order updated automatically for ${prefixedModel}.`)
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: `Move Personal account up in ${prefixedModel}` })
    );
    expect(api.setAIGatewayPrecedence).toHaveBeenCalledWith({
      model: 'deepseek-v4.1-flash',
      connectionIds: ['c1', 'c2'],
    });
    expect(screen.getByText('Saving order…')).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();
    expect(document.querySelector('[data-auto-moved="true"]')).toBeNull();

    await screen.findByText('Order saved');
    await waitFor(() => {
      expect(within(precedenceList).getAllByRole('listitem')[0]?.textContent).toContain(
        'Personal account'
      );
    });
  });

  it('shows Apply to all only on the enabled page with loaded models and hides it in other states', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');
    const applyButtons = screen.getAllByRole('button', { name: /^Apply precedence from/ });
    expect(applyButtons).toHaveLength(1);
    expect(applyButtons[0]?.getAttribute('aria-label')).toBe(
      'Apply precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to all other models'
    );

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter models' }), {
      target: { value: 'zzz' },
    });
    expect(screen.getByText('No models match "zzz".')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
    cleanup();

    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ enabled: false, connections: [], statuses: [] }),
    });
    renderPage();
    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
    cleanup();

    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'error', message: 'EADDRINUSE' } }),
    });
    renderPage();
    await screen.findByRole('heading', { name: 'Gateway unavailable' });
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
    cleanup();

    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'stopped' } }),
    });
    renderPage();
    await screen.findByRole('heading', { name: 'Gateway stopped' });
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
  });

  it('shows no Apply action while models load, fail, are empty, or are filtered to no match', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    const modelsPending = deferred<{ ok: true; data: { models: ModelRoutingView[] } }>();
    api.fetchAIGatewayModels.mockReturnValueOnce(modelsPending.promise);
    renderPage();
    await waitForReady();
    expect(screen.getByLabelText('Loading models')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
    cleanup();

    api.fetchAIGatewayModels.mockResolvedValueOnce({
      ok: false,
      error: { code: 'internal_error', message: 'Catalog request failed.' },
    });
    renderPage();
    await screen.findByText("Couldn't load models");
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
    cleanup();

    api.fetchAIGatewayModels.mockResolvedValueOnce({
      ok: true,
      data: { models: [], warning: 'Catalog unavailable' },
    });
    renderPage();
    await screen.findByText('Catalog unavailable');
    expect(screen.queryAllByRole('button', { name: /^Apply precedence from/ })).toHaveLength(0);
  });

  it('applies precedence to all targets through one atomic call and updates cards from cache', async () => {
    const sourceModel: ModelRoutingView = {
      ...modelDeepseek,
      connectionIds: ['c2', 'c1'],
    };
    const targetModel: ModelRoutingView = {
      ...modelGpt,
      connectionIds: ['c1'],
    };
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
      }),
    });
    api.fetchAIGatewayModels.mockResolvedValue({
      ok: true,
      data: { models: [sourceModel, targetModel] },
    });
    api.applyAIGatewayPrecedence.mockResolvedValue({
      ok: true,
      data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5-mini'] },
    });

    renderPage();
    await waitForReady();
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Apply precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to all other models',
      })
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('1 model will change.')).toBeTruthy();
    expect(
      within(dialog).getByText('1 already configured model will be overwritten.')
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 1 model' }));

    await waitFor(() => {
      expect(api.applyAIGatewayPrecedence).toHaveBeenCalledTimes(1);
    });
    expect(api.applyAIGatewayPrecedence).toHaveBeenCalledWith({
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: ['c2', 'c1'],
      targetBaseModels: ['gpt-5-mini'],
    });
    expect(api.setAIGatewayPrecedence).not.toHaveBeenCalled();
    expect(api.fetchAIGatewayModels).toHaveBeenCalledTimes(1);
    expect(api.checkAIGatewayConnectionKey).not.toHaveBeenCalled();
    expect(api.setAIGatewayConnectionEnabled).not.toHaveBeenCalled();
    expect(api.replaceAIGatewayConnectionKey).not.toHaveBeenCalled();
    expect(api.deleteAIGatewayConnection).not.toHaveBeenCalled();
    expect(counterValue('Total requests')).toBe('0');

    await screen.findByText(
      'Applied precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to 1 model.'
    );
    expect(
      screen.getByText('Precedence applied from chatroom-local-ai-gateway/deepseek-v4.1-flash')
    ).toBeTruthy();
    expect(screen.queryByText('Order updated automatically')).toBeNull();

    const gptHeading = screen.getByRole('heading', {
      level: 4,
      name: 'chatroom-local-ai-gateway/gpt-5-mini',
    });
    const gptCard = gptHeading.closest('div.flex.flex-col.gap-3') as HTMLElement;
    await waitFor(() => {
      expect(
        within(gptCard)
          .getAllByRole('listitem')
          .map((row) => row.textContent)
      ).toEqual([
        expect.stringContaining('Work account'),
        expect.stringContaining('Personal account'),
      ]);
    });

    const sourceHeading = screen.getByRole('heading', {
      level: 4,
      name: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    });
    const sourceCard = sourceHeading.closest('div.flex.flex-col.gap-3') as HTMLElement;
    await waitFor(() => {
      expect(
        within(sourceCard)
          .getAllByRole('listitem')
          .map((row) => row.textContent)
      ).toEqual([
        expect.stringContaining('Work account'),
        expect.stringContaining('Personal account'),
      ]);
    });
    expect(within(sourceCard).queryByText(/Precedence applied from/)).toBeNull();
    await waitFor(() => {
      expect(
        (
          screen.getByRole('button', {
            name: 'Apply precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to all other models',
          }) as HTMLButtonElement
        ).disabled
      ).toBe(true);
      expect(within(sourceCard).getByText('All other models already match.')).toBeTruthy();
    });
  });

  it('leaves target cards unchanged on apply failure and retries the same plan', async () => {
    const second = deferred<{
      ok: true;
      data: { sourceBaseModel: string; updatedBaseModels: string[] };
    }>();
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
      }),
    });
    api.fetchAIGatewayModels.mockResolvedValue({
      ok: true,
      data: { models: [modelDeepseek, modelGpt] },
    });
    api.applyAIGatewayPrecedence
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Store locked' },
      })
      .mockReturnValueOnce(second.promise);

    renderPage();
    await waitForReady();
    await screen.findByText('chatroom-local-ai-gateway/gpt-5-mini');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Apply precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to all other models',
      })
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply precedence to 1 model' }));

    const errorText = await screen.findByText(
      'Could not apply precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash. Store locked'
    );
    expect(errorText.closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByText('Unconfigured')).toBeTruthy();
    expect(screen.queryByText(/Precedence applied from/)).toBeNull();
    expect(api.fetchAIGatewayModels).toHaveBeenCalledTimes(1);
    expect(api.setAIGatewayPrecedence).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.applyAIGatewayPrecedence).toHaveBeenCalledTimes(2));
    expect(api.applyAIGatewayPrecedence).toHaveBeenLastCalledWith({
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: ['c1'],
      targetBaseModels: ['gpt-5-mini'],
    });
    await act(async () => {
      second.resolve({
        ok: true,
        data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5-mini'] },
      });
    });
    await screen.findByText(
      'Applied precedence from chatroom-local-ai-gateway/deepseek-v4.1-flash to 1 model.'
    );
    await waitFor(() => {
      expect(
        screen.getByText('Precedence applied from chatroom-local-ai-gateway/deepseek-v4.1-flash')
      ).toBeTruthy();
    });
  });
});

describe('AIGatewayPage live updates', () => {
  it('prepends, dedupes, and caps failover events and updates connection status', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();
    expect(latestHandlers).toBeTruthy();

    act(() => {
      latestHandlers?.onFailover?.(eventOne);
    });
    const list = await screen.findByRole('list', { name: 'Recent failover events' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);

    act(() => {
      latestHandlers?.onFailover?.(eventOne);
    });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);

    await act(async () => {
      for (let i = 0; i < 101; i += 1) {
        latestHandlers?.onFailover?.({
          ...eventOne,
          id: `extra-${i}`,
          model: `model-${i}`,
        });
      }
    });
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')).toHaveLength(100);
    });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('model-100');

    act(() => {
      latestHandlers?.onConnectionStatus?.({
        connectionId: 'c1',
        health: 'error',
        lastFailureKind: 'overload',
        lastFailureReason: 'Provider overloaded',
        lastFailureAt: '2026-01-02T03:04:05.000Z',
      });
    });
    await screen.findByText('Error');
    expect(screen.getByText(/Provider overloaded/)).toBeTruthy();
  });

  it('refetches the snapshot on configChanged and gatewayStatus push', async () => {
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({ ok: true, data: makeSnapshot() })
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ connections: [conn('c1', 'Refetched account', '••••abcd')] }),
      });
    renderPage();
    await waitForReady();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    expect((await screen.findAllByText('Refetched account')).length).toBeGreaterThanOrEqual(1);

    api.fetchAIGatewaySnapshot.mockResolvedValueOnce({
      ok: true,
      data: makeSnapshot({ gateway: { state: 'error', message: 'Bind failed' } }),
    });
    act(() => {
      latestHandlers?.onGatewayStatus?.({ state: 'error', message: 'Bind failed' });
    });
    await screen.findByRole('heading', { name: 'Gateway unavailable' });
    expect(screen.getByText('Bind failed')).toBeTruthy();
  });

  it('updates traffic summary, prepends, dedupes, and caps live traffic pushes', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    const first = makeTrafficEntry('t1', { model: 'chatroom-local-ai-gateway/first-model' });
    act(() => {
      latestHandlers?.onTraffic?.({
        summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
        entry: first,
      });
    });
    const list = await screen.findByRole('list', { name: 'Recent gateway traffic' });
    expect(trafficRows(list)).toHaveLength(1);
    expect(trafficRows(list)[0]?.textContent).toContain('chatroom-local-ai-gateway/first-model');
    expect(counterValue('Total requests')).toBe('1');
    expect(counterValue('First-attempt success')).toBe('1');

    act(() => {
      latestHandlers?.onTraffic?.({
        summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
        entry: first,
      });
    });
    expect(trafficRows(list)).toHaveLength(1);

    await act(async () => {
      for (let i = 2; i <= 101; i += 1) {
        const failoverSuccess = i >= 50 ? 5 : 0;
        const failed = i >= 50 ? 2 : 0;
        const firstAttemptSuccess = i - failoverSuccess - failed;
        latestHandlers?.onTraffic?.({
          summary: { total: i, firstAttemptSuccess, failoverSuccess, failed },
          entry: makeTrafficEntry(`t-${i}`, {
            model: `chatroom-local-ai-gateway/model-${i}-end`,
          }),
        });
      }
    });
    await waitFor(() => {
      expect(trafficRows(list)).toHaveLength(100);
    });
    const rows = trafficRows(list);
    expect(rows[0]?.textContent).toContain('chatroom-local-ai-gateway/model-101-end');
    expect(within(list).queryByText('chatroom-local-ai-gateway/first-model')).toBeNull();
    expect(counterValue('Total requests')).toBe('101');
    expect(counterValue('First-attempt success')).toBe('94');
    expect(counterValue('Failover success')).toBe('5');
    expect(counterValue('Failed requests')).toBe('2');
  });

  it('announces coalesced live traffic after the delay and not initial entries', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        traffic: {
          summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
          recent: [makeTrafficEntry('t0')],
        },
      }),
    });
    renderPage();
    await waitForReady();
    expect(screen.queryByText(/New gateway request:/)).toBeNull();

    act(() => {
      latestHandlers?.onTraffic?.({
        summary: { total: 2, firstAttemptSuccess: 1, failoverSuccess: 1, failed: 0 },
        entry: makeTrafficEntry('t1', { outcome: 'failover_success' }),
      });
    });
    await waitFor(
      () => {
        expect(
          screen.getByText(
            'New gateway request: Failover success for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 2.'
          )
        ).toBeTruthy();
      },
      { timeout: 3000 }
    );
  });

  it('coalesces multiple live traffic pushes into one announcement', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    act(() => {
      latestHandlers?.onTraffic?.({
        summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
        entry: makeTrafficEntry('t1'),
      });
      latestHandlers?.onTraffic?.({
        summary: { total: 2, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 1 },
        entry: makeTrafficEntry('t2', { outcome: 'all_failed' }),
      });
    });
    await waitFor(
      () => {
        expect(
          screen.getByText(
            '2 new gateway requests. Latest: Failed for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 2.'
          )
        ).toBeTruthy();
      },
      { timeout: 3000 }
    );
  });

  it('shows cached traffic again on re-enable and replaces it after a restart refetch', async () => {
    const traffic = {
      summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
      recent: [makeTrafficEntry('t1')],
    };
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({ ok: true, data: makeSnapshot({ enabled: true, traffic }) })
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ enabled: false, connections: [], statuses: [], traffic }),
      })
      .mockResolvedValueOnce({ ok: true, data: makeSnapshot({ enabled: true, traffic }) })
      .mockResolvedValueOnce({ ok: true, data: makeSnapshot({ enabled: true }) })
      .mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();
    expect(screen.getByRole('list', { name: 'Recent gateway traffic' })).toBeTruthy();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await screen.findByText('Gateway ready');
    expect(screen.getByRole('list', { name: 'Recent gateway traffic' })).toBeTruthy();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    });
    expect(screen.getByText('No gateway requests yet.')).toBeTruthy();
  });
});

describe('AIGatewayPage connection key checks', () => {
  it('renders Check key for enabled and disabled rows and keeps disabled rows checkable', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
      }),
    });
    renderPage();
    await waitForReady();

    const personalButton = screen.getByRole('button', { name: 'Check key for Personal account' });
    const workButton = screen.getByRole('button', { name: 'Check key for Work account' });
    expect((personalButton as HTMLButtonElement).disabled).toBe(false);
    expect((workButton as HTMLButtonElement).disabled).toBe(false);
    expect(personalButton.textContent).toContain('Check key');
    expect(screen.getAllByText('Disabled').length).toBeGreaterThanOrEqual(1);
  });

  it('shows pending copy, locks only its own row, hides the old result, and checks rows independently', async () => {
    const personalCheck = deferred<{
      ok: true;
      data: KeyCheckEntryView | null;
    }>();
    const workCheck = deferred<{
      ok: true;
      data: KeyCheckEntryView | null;
    }>();
    api.checkAIGatewayConnectionKey
      .mockReturnValueOnce(personalCheck.promise)
      .mockReturnValueOnce(workCheck.promise);
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
        keyChecks: [makeKeyCheck('c1')],
      }),
    });
    renderPage();
    await waitForReady();

    const personalRow = connectionRow('Personal account');
    expect(within(personalRow).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Check key for Personal account' }));
    expect(api.checkAIGatewayConnectionKey).toHaveBeenCalledTimes(1);
    expect(api.checkAIGatewayConnectionKey).toHaveBeenLastCalledWith({ id: 'c1' });

    const checkingPersonal = screen.getByRole('button', {
      name: 'Checking key for Personal account',
    }) as HTMLButtonElement;
    expect(checkingPersonal.disabled).toBe(true);
    expect(checkingPersonal.getAttribute('aria-busy')).toBe('true');
    expect(checkingPersonal.textContent).toContain('Checking…');
    expect(within(personalRow).queryByText('Valid')).toBeNull();
    expect(within(personalRow).getByText('Checking key for Personal account…')).toBeTruthy();

    fireEvent.click(checkingPersonal);
    expect(api.checkAIGatewayConnectionKey).toHaveBeenCalledTimes(1);

    const workButton = screen.getByRole('button', {
      name: 'Check key for Work account',
    }) as HTMLButtonElement;
    expect(workButton.disabled).toBe(false);
    fireEvent.click(workButton);
    expect(api.checkAIGatewayConnectionKey).toHaveBeenCalledTimes(2);
    expect(api.checkAIGatewayConnectionKey).toHaveBeenLastCalledWith({ id: 'c2' });
    expect(screen.getByRole('button', { name: 'Checking key for Work account' })).toBeTruthy();

    await act(async () => {
      workCheck.resolve({ ok: true, data: null });
    });
    await waitFor(() => {
      expect(
        (
          screen.getByRole('button', {
            name: 'Check key for Work account',
          }) as HTMLButtonElement
        ).disabled
      ).toBe(false);
    });
    expect(within(connectionRow('Work account')).queryByText('Valid')).toBeNull();
    expect(screen.getByRole('button', { name: 'Checking key for Personal account' })).toBeTruthy();

    const finalEntry = makeKeyCheck('c1', {
      status: 'invalid',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    await act(async () => {
      personalCheck.resolve({ ok: true, data: finalEntry });
    });
    await waitFor(() => {
      expect(within(connectionRow('Personal account')).getByText('Invalid key')).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: 'Check key for Personal account' }) as HTMLButtonElement
    ).toBeTruthy();
  });

  it('updates the result when server pushes checking and final states', async () => {
    const pendingCheck = deferred<{ ok: true; data: KeyCheckEntryView | null }>();
    api.checkAIGatewayConnectionKey.mockReturnValueOnce(pendingCheck.promise);
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ keyChecks: [makeKeyCheck('c1')] }),
    });
    renderPage();
    await waitForReady();
    expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Check key for Personal account' }));
    expect(within(connectionRow('Personal account')).queryByText('Valid')).toBeNull();

    act(() => {
      latestHandlers?.onKeyCheck?.({
        connectionId: 'c1',
        check: {
          connectionId: 'c1',
          status: 'checking',
          startedAt: '2026-01-02T03:04:04.000Z',
        },
      });
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Checking key for Personal account' })
      ).toBeTruthy();
    });

    await act(async () => {
      pendingCheck.resolve({ ok: true, data: null });
    });
    expect(screen.getByRole('button', { name: 'Checking key for Personal account' })).toBeTruthy();

    const invalidEntry = makeKeyCheck('c1', {
      status: 'invalid',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    act(() => {
      latestHandlers?.onKeyCheck?.({ connectionId: 'c1', check: invalidEntry });
    });

    await waitFor(() => {
      expect(within(connectionRow('Personal account')).getByText('Invalid key')).toBeTruthy();
    });
    const row = connectionRow('Personal account');
    expect(within(row).getByText('Invalid key')).toBeTruthy();
    expect(within(row).getByText('Invalid API key (HTTP 401)')).toBeTruthy();
    expect(
      within(row)
        .getByText(/^Checked /)
        .getAttribute('title')
    ).toBeTruthy();
    expect(row.textContent).toContain('HTTP 401');
    expect(row.textContent?.match(/HTTP 401/g)).toHaveLength(1);
  });

  it('renders valid, invalid, rate limited, and could not verify result states with exact tokens', async () => {
    const spare = conn('c3', 'Spare account', '••••1234');
    const fourth = conn('c4', 'Fourth account', '••••5678');
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work, spare, fourth],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
          { connectionId: 'c3', health: 'ready' },
          { connectionId: 'c4', health: 'ready' },
        ],
        keyChecks: [
          makeKeyCheck('c1'),
          makeKeyCheck('c2', {
            status: 'invalid',
            httpStatus: 401,
            reason: 'Invalid API key (HTTP 401)',
          }),
          makeKeyCheck('c3', {
            status: 'rate_limited',
            httpStatus: 429,
            reason: 'Rate limited (HTTP 429)',
          }),
          makeKeyCheck('c4', {
            status: 'could_not_verify',
            httpStatus: 500,
            reason: 'Upstream error (HTTP 500)',
          }),
        ],
      }),
    });
    renderPage();
    await waitForReady();

    const validRow = connectionRow('Personal account');
    expect(within(validRow).getByText('Valid').className).toContain('text-chatroom-status-success');
    expect(
      within(validRow)
        .getByText(/^Checked /)
        .getAttribute('title')
    ).toBeTruthy();
    expect(within(validRow).getByText('HTTP 200')).toBeTruthy();
    expect(within(validRow).getByText('Key accepted')).toBeTruthy();

    const invalidRow = connectionRow('Work account');
    expect(within(invalidRow).getByText('Invalid key').className).toContain(
      'text-chatroom-status-error'
    );
    expect(within(invalidRow).queryByText('HTTP 401')).toBeNull();
    expect(within(invalidRow).getByText('Invalid API key (HTTP 401)')).toBeTruthy();

    const rateLimitedRow = connectionRow('Spare account');
    expect(within(rateLimitedRow).getByText('Rate limited or exhausted').className).toContain(
      'text-chatroom-status-warning'
    );
    expect(within(rateLimitedRow).queryByText('HTTP 429')).toBeNull();
    expect(
      within(rateLimitedRow).getByText('Key accepted, but unavailable now. Rate limited (HTTP 429)')
    ).toBeTruthy();

    const unverifiedRow = connectionRow('Fourth account');
    const unverifiedBadge = within(unverifiedRow).getByText('Could not verify');
    expect(unverifiedBadge.className).toContain('border-chatroom-border-strong');
    expect(unverifiedBadge.className).toContain('text-chatroom-text-secondary');
    expect(within(unverifiedRow).queryByText('HTTP 500')).toBeNull();
    expect(within(unverifiedRow).getByText('Upstream error (HTTP 500)')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/sk-/);
  });

  it('shows a check error alert, hides the result while the error is visible, and retries', async () => {
    api.checkAIGatewayConnectionKey
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'Socket unavailable' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: makeKeyCheck('c1', {
          status: 'could_not_verify',
          httpStatus: 500,
          reason: 'Upstream error (HTTP 500)',
        }),
      });
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ keyChecks: [makeKeyCheck('c1')] }),
    });
    renderPage();
    await waitForReady();
    expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Check key for Personal account' }));

    const alert = await within(connectionRow('Personal account')).findByRole('alert');
    expect(alert.textContent).toContain('Could not check key. Socket unavailable');
    expect(within(connectionRow('Personal account')).queryByText('Valid')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(api.checkAIGatewayConnectionKey).toHaveBeenCalledTimes(2);
    expect(api.checkAIGatewayConnectionKey).toHaveBeenLastCalledWith({ id: 'c1' });

    await waitFor(() => {
      expect(within(connectionRow('Personal account')).getByText('Could not verify')).toBeTruthy();
    });
    expect(within(connectionRow('Personal account')).queryByRole('alert')).toBeNull();
  });

  it('clears the cached result on replace key and keeps no stale result while pending', async () => {
    const pendingCheck = deferred<{ ok: true; data: KeyCheckEntryView | null }>();
    api.checkAIGatewayConnectionKey.mockReturnValueOnce(pendingCheck.promise);
    api.replaceAIGatewayConnectionKey.mockResolvedValue({
      ok: true,
      data: conn('c1', 'Personal account', '••••9876'),
    });
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ keyChecks: [makeKeyCheck('c1')] }),
    });
    renderPage();
    await waitForReady();
    expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Check key for Personal account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    fireEvent.change(form.getByLabelText('API key'), {
      target: { value: 'sk-replacement-secret-9876' },
    });
    fireEvent.click(form.getByRole('button', { name: 'Replace key' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByText('••••9876')).toBeTruthy();
    expect(screen.queryByText('Valid')).toBeNull();

    await act(async () => {
      pendingCheck.resolve({ ok: true, data: null });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Check key for Personal account' })).toBeTruthy();
    });
    expect(screen.queryByText('Valid')).toBeNull();
  });

  it('clears a check error alert after Replace key succeeds so new results can display', async () => {
    api.checkAIGatewayConnectionKey.mockResolvedValueOnce({
      ok: false,
      error: { code: 'internal_error', message: 'Socket unavailable' },
    });
    api.replaceAIGatewayConnectionKey.mockResolvedValue({
      ok: true,
      data: conn('c1', 'Personal account', '••••9876'),
    });
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    fireEvent.click(screen.getByRole('button', { name: 'Check key for Personal account' }));
    const initialRow = connectionRow('Personal account');
    const alert = await within(initialRow).findByRole('alert');
    expect(alert.textContent).toContain('Could not check key. Socket unavailable');
    expect(within(initialRow).getByRole('button', { name: 'Retry' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    fireEvent.change(form.getByLabelText('API key'), {
      target: { value: 'sk-replacement-secret-9876' },
    });
    fireEvent.click(form.getByRole('button', { name: 'Replace key' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const replacedRow = connectionRow('Personal account');
    expect(within(replacedRow).queryByRole('alert')).toBeNull();
    expect(within(replacedRow).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(replacedRow).queryByText(/Could not check key/)).toBeNull();

    act(() => {
      latestHandlers?.onKeyCheck?.({ connectionId: 'c1', check: makeKeyCheck('c1') });
    });
    await waitFor(() => {
      expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();
    });
  });

  it('clears the cached result on delete, ignores pushes for absent connections, and clears on null push', async () => {
    api.deleteAIGatewayConnection.mockResolvedValue({ ok: true, data: { deleted: true } });
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [personal, work],
        statuses: [
          { connectionId: 'c1', health: 'ready' },
          { connectionId: 'c2', health: 'ready' },
        ],
        keyChecks: [makeKeyCheck('c1')],
      }),
    });
    renderPage();
    await waitForReady();

    act(() => {
      latestHandlers?.onKeyCheck?.({
        connectionId: 'missing',
        check: makeKeyCheck('missing'),
      });
    });
    await waitFor(() => {
      expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete connection' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.queryByText('Personal account')).toBeNull();
    expect(screen.queryByText('Valid')).toBeNull();

    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        connections: [work],
        statuses: [{ connectionId: 'c2', health: 'ready' }],
        keyChecks: [makeKeyCheck('c2')],
      }),
    });
    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await waitFor(() => {
      expect(within(connectionRow('Work account')).getByText('Valid')).toBeTruthy();
    });
    act(() => {
      latestHandlers?.onKeyCheck?.({ connectionId: 'c2', check: null });
    });
    await waitFor(() => {
      expect(screen.queryByText('Valid')).toBeNull();
    });
  });

  it('keeps a check result across rename and enable or disable', async () => {
    api.renameAIGatewayConnection.mockResolvedValue({
      ok: true,
      data: conn('c1', 'Renamed account', '••••abcd'),
    });
    api.setAIGatewayConnectionEnabled.mockResolvedValue({
      ok: true,
      data: conn('c1', 'Renamed account', '••••abcd', false),
    });
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ keyChecks: [makeKeyCheck('c1')] }),
    });
    renderPage();
    await waitForReady();
    expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    fireEvent.change(form.getByLabelText('Label'), { target: { value: 'Renamed account' } });
    fireEvent.click(form.getByRole('button', { name: 'Save label' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(within(connectionRow('Renamed account')).getByText('Valid')).toBeTruthy();

    fireEvent.click(screen.getByRole('switch', { name: 'Enable connection Renamed account' }));
    await waitFor(() => {
      expect(
        screen
          .getByRole('switch', { name: 'Enable connection Renamed account' })
          .getAttribute('aria-checked')
      ).toBe('false');
    });
    expect(within(connectionRow('Renamed account')).getByText('Valid')).toBeTruthy();
  });

  it('clears results after a restarted daemon snapshot refetch returns empty keyChecks', async () => {
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ keyChecks: [makeKeyCheck('c1')] }),
      })
      .mockResolvedValueOnce({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();
    expect(within(connectionRow('Personal account')).getByText('Valid')).toBeTruthy();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await waitFor(() => {
      expect(screen.queryByText('Valid')).toBeNull();
    });
  });
});

describe('AIGatewayPage key rotations', () => {
  it('renders the empty Key rotations panel on the enabled page', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    expect(screen.getByRole('heading', { name: 'Key rotations' })).toBeTruthy();
    const counter = screen.getByText('0 total');
    expect(counter.getAttribute('aria-label')).toBe('0 key rotations');
    expect(screen.getByText('Current daemon run only. Latest 100, newest first.')).toBeTruthy();
    expect(screen.getByText('No key rotations yet.')).toBeTruthy();
    expect(
      screen.getByText(
        "Rotations appear here when a connection hits a rate limit or runs out of quota and the gateway moves it to the bottom of the model's precedence list."
      )
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
  });

  it('renders populated rotations newest first with labels, reasons, targets, and outcomes', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        keyRotations: {
          total: 3,
          recent: [
            makeRotationEvent('r3', { connectionLabel: 'Spare account', outcome: 'success' }),
            makeRotationEvent('r2', {
              connectionLabel: 'Work account',
              failureKind: 'quota',
              outcome: 'failure',
              retryTargetConnectionId: 'c3',
              retryTargetLabel: 'Spare account',
            }),
            makeRotationEvent('r1', {
              connectionLabel: 'Personal account',
              failureKind: 'rate_limit',
              outcome: 'no_next',
              retryTargetConnectionId: undefined,
              retryTargetLabel: undefined,
            }),
          ],
        },
      }),
    });
    renderPage();
    await waitForReady();

    expect(screen.getByText('3 total').getAttribute('aria-label')).toBe('3 key rotations');
    const list = screen.getByRole('list', { name: 'Recent key rotations' });
    expect(list.getAttribute('tabindex')).toBe('0');
    const rows = rotationRows();
    expect(rows).toHaveLength(3);

    expect(rows[0]!.textContent).toContain('Spare account');
    expect(rows[0]!.textContent).toContain('Succeeded');
    expect(rows[0]!.textContent).toContain('Retry target: Work account');

    expect(rows[1]!.textContent).toContain('Work account');
    expect(rows[1]!.textContent).toContain('Failed');
    expect(rows[1]!.textContent).toContain('Exhausted');
    expect(rows[1]!.textContent).toContain('Retry target: Spare account');

    expect(rows[2]!.textContent).toContain('Personal account');
    expect(rows[2]!.textContent).toContain('No next connection');
    expect(rows[2]!.textContent).toContain('Rate limit');
    expect(rows[2]!.textContent).toContain('Retry target: No next connection');
    expect(rows[2]!.textContent).toContain('Session 9f2a1c3d');
    expect(document.body.textContent).not.toContain('9f2a1c3d-aaaa-bbbb-cccc-000000000000');
  });

  it('updates total, prepends, dedupes, and caps live rotation pushes at 100', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({ ok: true, data: makeSnapshot() });
    renderPage();
    await waitForReady();

    const first = makeRotationEvent('r-1', { connectionLabel: 'Account 1' });
    act(() => {
      latestHandlers?.onKeyRotation?.({ total: 1, event: first });
    });
    await waitFor(() => {
      expect(rotationRows()).toHaveLength(1);
    });
    expect(screen.getByText('1 total').getAttribute('aria-label')).toBe('1 key rotations');
    expect(rotationRows()[0]!.textContent).toContain('Account 1');

    act(() => {
      latestHandlers?.onKeyRotation?.({ total: 1, event: first });
    });
    await waitFor(() => {
      expect(rotationRows()).toHaveLength(1);
    });

    await act(async () => {
      for (let i = 2; i <= 101; i += 1) {
        latestHandlers?.onKeyRotation?.({
          total: i,
          event: makeRotationEvent(`r-${i}`, {
            connectionLabel: `Account ${i}`,
            model: `chatroom-local-ai-gateway/model-${i}-end`,
          }),
        });
      }
    });
    await waitFor(() => {
      expect(rotationRows()).toHaveLength(100);
    });
    expect(screen.getByText('101 total').getAttribute('aria-label')).toBe('101 key rotations');
    expect(rotationRows()[0]!.textContent).toContain('Account 101');
    expect(rotationRows()[0]!.textContent).toContain('chatroom-local-ai-gateway/model-101-end');
    expect(screen.queryByText('Account 1')).toBeNull();
  });

  it('hides cached rotations on disable and shows them again on re-enable in the same run', async () => {
    const keyRotations = {
      total: 1,
      recent: [makeRotationEvent('r1')],
    };
    api.fetchAIGatewaySnapshot
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ enabled: true, keyRotations }),
      })
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({
          enabled: false,
          connections: [],
          statuses: [],
          keyRotations,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ enabled: true, keyRotations }),
      })
      .mockResolvedValueOnce({
        ok: true,
        data: makeSnapshot({ enabled: true, keyRotations: { total: 0, recent: [] } }),
      });
    renderPage();
    await waitForReady();
    expect(screen.getByRole('list', { name: 'Recent key rotations' })).toBeTruthy();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await screen.findByRole('heading', { name: 'AI Gateway is off' });
    expect(screen.queryByText('Key rotations')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
    expect(screen.queryByText('No key rotations yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: /key for/ })).toBeNull();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await screen.findByText('Gateway ready');
    expect(screen.getByRole('list', { name: 'Recent key rotations' })).toBeTruthy();

    act(() => {
      latestHandlers?.onConfigChanged?.();
    });
    await waitFor(() => {
      expect(screen.getByText('No key rotations yet.')).toBeTruthy();
    });
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
  });

  it('announces coalesced rotations separately from traffic and skips initial snapshot entries', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({
        keyRotations: {
          total: 1,
          recent: [makeRotationEvent('r0', { connectionLabel: 'Initial account' })],
        },
      }),
    });
    renderPage();
    await waitForReady();

    expect(liveRegions()).toHaveLength(3);
    expect(liveRegions()[2]!.textContent).toBe('');
    expect(liveRegions()[1]!.textContent).not.toContain('Key rotation:');

    act(() => {
      latestHandlers?.onKeyRotation?.({
        total: 2,
        event: makeRotationEvent('r1', { connectionLabel: 'Personal account' }),
      });
    });
    await waitFor(
      () => {
        expect(liveRegions()[2]!.textContent).toBe(
          'Key rotation: Personal account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. Retried on Work account: Succeeded.'
        );
      },
      { timeout: 3000 }
    );
    expect(liveRegions()[1]!.textContent).not.toContain('Key rotation:');

    act(() => {
      latestHandlers?.onKeyRotation?.({
        total: 3,
        event: makeRotationEvent('r2', {
          connectionLabel: 'Work account',
          failureKind: 'quota',
          outcome: 'failure',
          retryTargetConnectionId: 'c1',
          retryTargetLabel: 'Personal account',
        }),
      });
      latestHandlers?.onKeyRotation?.({
        total: 4,
        event: makeRotationEvent('r3', {
          connectionLabel: 'Spare account',
          failureKind: 'quota',
          outcome: 'no_next',
          retryTargetConnectionId: undefined,
          retryTargetLabel: undefined,
        }),
      });
      latestHandlers?.onTraffic?.({
        summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
        entry: makeTrafficEntry('t1'),
      });
    });
    await waitFor(
      () => {
        expect(liveRegions()[2]!.textContent).toBe(
          '2 key rotations. Latest: Spare account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. No next connection.'
        );
        expect(liveRegions()[1]!.textContent).toBe(
          'New gateway request: Success for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 1.'
        );
      },
      { timeout: 3000 }
    );
    expect(liveRegions()[2]!.textContent).not.toContain('New gateway request');
    expect(liveRegions()[2]!.textContent).not.toContain('Total requests');
    expect(liveRegions()[1]!.textContent).not.toContain('Key rotation:');
  }, 15000);
});
