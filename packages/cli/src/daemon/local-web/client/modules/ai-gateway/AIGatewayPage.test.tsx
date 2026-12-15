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
  setAIGatewayPrecedence: vi.fn(),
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
    setAIGatewayPrecedence: api.setAIGatewayPrecedence,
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

function makeSnapshot(overrides: Partial<GatewaySnapshot> = {}): GatewaySnapshot {
  return {
    gateway: { state: 'ready', port: 41234 },
    connections: [personal],
    statuses: [{ connectionId: 'c1', health: 'ready' }],
    failoverEvents: [],
    ...overrides,
  };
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

    pending.resolve({ ok: true, data: makeSnapshot() });
    await waitFor(async () => {
      await waitForReady();
    });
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
  });

  it('shows the empty state with exactly one Add action and opens the dialog', async () => {
    api.fetchAIGatewaySnapshot.mockResolvedValue({
      ok: true,
      data: makeSnapshot({ connections: [], statuses: [] }),
    });
    renderPage();

    await screen.findByText('No connections yet');
    const addButtons = screen.getAllByRole('button', { name: 'Add connection' });
    expect(addButtons).toHaveLength(1);
    expect(screen.queryByText('Model precedence')).toBeNull();
    expect(screen.queryByText('Recent failover events')).toBeNull();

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
        'This removes the connection from every model precedence list and deletes the stored key. This cannot be undone.'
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
    await screen.findByText('No connections yet');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByText('Personal account deleted.')).toBeTruthy();
    const heading = screen.getByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(api.deleteAIGatewayConnection).toHaveBeenCalledTimes(2);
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
});
