import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyAIGatewayPrecedence,
  checkAIGatewayConnectionKey,
  createAIGatewayConnection,
  deleteAIGatewayConnection,
  fetchAIGatewaySnapshot,
  readFieldError,
  subscribeAIGatewayEvents,
} from './api';
import type {
  AIGatewayEventHandlers,
  ConnectionView,
  FailoverEventView,
  GatewaySnapshot,
  KeyCheckEntryView,
  KeyCheckPushPayload,
  KeyRotationEventView,
  KeyRotationPushPayload,
  TrafficPushPayload,
} from './schemas';

const socket = vi.hoisted(() => ({
  emitWithAck: vi.fn(),
  subscribeEvent: vi.fn(),
}));

vi.mock('@/lib/socket', () => ({
  emitWithAck: socket.emitWithAck,
  subscribeEvent: socket.subscribeEvent,
}));

const connection: ConnectionView = {
  id: 'c1',
  label: 'Personal account',
  maskedKey: '••••abcd',
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const snapshot: GatewaySnapshot = {
  gateway: { state: 'ready', port: 41234 },
  enabled: true,
  connections: [connection],
  statuses: [{ connectionId: 'c1', health: 'ready' }],
  failoverEvents: [],
  traffic: {
    summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
    recent: [],
  },
  keyRotations: { total: 0, recent: [] },
  keyChecks: [],
};

const keyRotationEvent: KeyRotationEventView = {
  id: 'r1',
  at: '2026-01-02T03:04:05.000Z',
  model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
  sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
  connectionId: 'c1',
  connectionLabel: 'Personal account',
  failureKind: 'rate_limit',
  retryTargetConnectionId: 'c2',
  retryTargetLabel: 'Work account',
  outcome: 'success',
};

const keyCheck: KeyCheckEntryView = {
  connectionId: 'c1',
  status: 'valid',
  startedAt: '2026-01-02T03:04:05.000Z',
  checkedAt: '2026-01-02T03:04:06.000Z',
  httpStatus: 200,
  reason: 'Key accepted',
};

const failoverEvent: FailoverEventView = {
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

const listeners = new Map<string, (data: unknown) => void>();
const unsubscribes: ReturnType<typeof vi.fn>[] = [];

beforeEach(() => {
  socket.emitWithAck.mockReset();
  socket.subscribeEvent.mockReset();
  listeners.clear();
  unsubscribes.length = 0;
  socket.subscribeEvent.mockImplementation((event: string, listener: (data: unknown) => void) => {
    listeners.set(event, listener);
    const unsubscribe = vi.fn();
    unsubscribes.push(unsubscribe);
    return unsubscribe;
  });
});

describe('AI Gateway socket api', () => {
  it('returns parsed snapshot data and sends the event envelope', async () => {
    socket.emitWithAck.mockResolvedValue({ ok: true, data: snapshot });

    await expect(fetchAIGatewaySnapshot()).resolves.toEqual({ ok: true, data: snapshot });
    expect(socket.emitWithAck).toHaveBeenCalledWith('aiGateway.snapshot', {});
  });

  it('rejects a malformed snapshot with one clear error', async () => {
    socket.emitWithAck.mockResolvedValue({
      ok: true,
      data: {
        gateway: { state: 'ready' },
        enabled: true,
        connections: [],
        statuses: [],
        failoverEvents: [],
      },
    });

    await expect(fetchAIGatewaySnapshot()).resolves.toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'Unexpected response from AI Gateway.' },
    });
  });

  it('preserves server validation errors and sends the input payload', async () => {
    const error = {
      code: 'validation_error',
      message: 'Invalid input',
      details: { field: 'label', message: 'A connection with this label already exists.' },
    };
    socket.emitWithAck.mockResolvedValue({ ok: false, error });

    await expect(
      createAIGatewayConnection({ label: 'Work account', apiKey: 'sk-secret' })
    ).resolves.toEqual({ ok: false, error });
    expect(socket.emitWithAck).toHaveBeenCalledWith('aiGateway.connection.create', {
      label: 'Work account',
      apiKey: 'sk-secret',
    });
  });

  it('turns a socket rejection into an internal error ack', async () => {
    socket.emitWithAck.mockRejectedValue(new Error('socket closed'));

    await expect(deleteAIGatewayConnection({ id: 'c1' })).resolves.toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'socket closed' },
    });
  });

  it('checks a connection key and parses final, null, failure, and malformed acks', async () => {
    socket.emitWithAck.mockResolvedValueOnce({ ok: true, data: keyCheck });
    await expect(checkAIGatewayConnectionKey({ id: 'c1' })).resolves.toEqual({
      ok: true,
      data: keyCheck,
    });
    expect(socket.emitWithAck).toHaveBeenCalledWith('aiGateway.connection.checkKey', { id: 'c1' });

    socket.emitWithAck.mockResolvedValueOnce({ ok: true, data: null });
    await expect(checkAIGatewayConnectionKey({ id: 'c1' })).resolves.toEqual({
      ok: true,
      data: null,
    });

    const error = { code: 'not_found', message: 'Connection not found' };
    socket.emitWithAck.mockResolvedValueOnce({ ok: false, error });
    await expect(checkAIGatewayConnectionKey({ id: 'missing' })).resolves.toEqual({
      ok: false,
      error,
    });

    socket.emitWithAck.mockResolvedValueOnce({
      ok: true,
      data: { ...keyCheck, status: 'unknown' },
    });
    await expect(checkAIGatewayConnectionKey({ id: 'c1' })).resolves.toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'Unexpected response from AI Gateway.' },
    });
  });

  it('applies precedence through one atomic event and parses result and failure acks', async () => {
    const input = {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: ['c1', 'c2'],
      targetBaseModels: ['gpt-5-mini', 'qwen-3'],
    };
    socket.emitWithAck.mockResolvedValueOnce({
      ok: true,
      data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5-mini', 'qwen-3'] },
    });
    await expect(applyAIGatewayPrecedence(input)).resolves.toEqual({
      ok: true,
      data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5-mini', 'qwen-3'] },
    });
    expect(socket.emitWithAck).toHaveBeenCalledWith('aiGateway.precedence.apply', input);

    const error = {
      code: 'validation_error',
      message: 'Source model precedence changed. Review the current order and try again.',
    };
    socket.emitWithAck.mockResolvedValueOnce({ ok: false, error });
    await expect(applyAIGatewayPrecedence(input)).resolves.toEqual({ ok: false, error });

    socket.emitWithAck.mockResolvedValueOnce({
      ok: true,
      data: { sourceBaseModel: 'deepseek-v4.1-flash' },
    });
    await expect(applyAIGatewayPrecedence(input)).resolves.toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'Unexpected response from AI Gateway.' },
    });
  });

  it('reads field validation details at runtime', () => {
    expect(readFieldError({ field: 'apiKey', message: 'Key is invalid.' })).toEqual({
      field: 'apiKey',
      message: 'Key is invalid.',
    });
    expect(readFieldError({ field: 'connectionIds', message: 'Unknown id.' })).toEqual({
      field: 'connectionIds',
      message: 'Unknown id.',
    });
    expect(readFieldError({ field: 'unknown', message: 'Ignored.' })).toBeNull();
    expect(readFieldError({ field: 'label' })).toBeNull();
    expect(readFieldError(null)).toBeNull();
    expect(readFieldError(['label'])).toBeNull();
  });

  it('delivers parsed push events, ignores malformed payloads, and cleans up all listeners', () => {
    const handlers: AIGatewayEventHandlers = {
      onGatewayStatus: vi.fn(),
      onConnectionStatus: vi.fn(),
      onConfigChanged: vi.fn(),
      onFailover: vi.fn(),
      onTraffic: vi.fn(),
      onKeyRotation: vi.fn(),
      onKeyCheck: vi.fn(),
    };
    const cleanup = subscribeAIGatewayEvents(handlers);

    expect([...listeners.keys()]).toEqual([
      'aiGateway.gatewayStatus',
      'aiGateway.connectionStatus',
      'aiGateway.configChanged',
      'aiGateway.failover',
      'aiGateway.traffic',
      'aiGateway.keyRotation',
      'aiGateway.keyCheck',
    ]);

    listeners.get('aiGateway.failover')?.(failoverEvent);
    expect(handlers.onFailover).toHaveBeenCalledWith(failoverEvent);
    listeners.get('aiGateway.failover')?.({ ...failoverEvent, kind: 'unknown' });
    expect(handlers.onFailover).toHaveBeenCalledTimes(1);

    listeners.get('aiGateway.gatewayStatus')?.({ state: 'error', message: 'Bind failed' });
    expect(handlers.onGatewayStatus).toHaveBeenCalledWith({
      state: 'error',
      message: 'Bind failed',
    });
    listeners.get('aiGateway.gatewayStatus')?.({ state: 'ready' });
    expect(handlers.onGatewayStatus).toHaveBeenCalledTimes(1);

    listeners.get('aiGateway.connectionStatus')?.({ connectionId: 'c1', health: 'cooling_down' });
    expect(handlers.onConnectionStatus).toHaveBeenCalledWith({
      connectionId: 'c1',
      health: 'cooling_down',
    });
    listeners.get('aiGateway.connectionStatus')?.({ connectionId: 'c1', health: 'bogus' });
    expect(handlers.onConnectionStatus).toHaveBeenCalledTimes(1);

    listeners.get('aiGateway.configChanged')?.({});
    expect(handlers.onConfigChanged).toHaveBeenCalledTimes(1);

    const trafficPayload: TrafficPushPayload = {
      summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
      entry: {
        id: 't1',
        at: '2026-01-02T03:04:05.000Z',
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        outcome: 'success',
        attempts: [{ connectionId: 'c1', label: 'Personal account', status: 200 }],
        httpStatus: 200,
        latencyMs: 842,
      },
    };
    listeners.get('aiGateway.traffic')?.(trafficPayload);
    expect(handlers.onTraffic).toHaveBeenCalledWith(trafficPayload);
    listeners.get('aiGateway.traffic')?.({
      summary: trafficPayload.summary,
      entry: { ...trafficPayload.entry, outcome: 'unknown' },
    });
    expect(handlers.onTraffic).toHaveBeenCalledTimes(1);

    const rotationPayload: KeyRotationPushPayload = { total: 1, event: keyRotationEvent };
    listeners.get('aiGateway.keyRotation')?.(rotationPayload);
    expect(handlers.onKeyRotation).toHaveBeenCalledWith(rotationPayload);
    listeners.get('aiGateway.keyRotation')?.({
      ...rotationPayload,
      event: { ...keyRotationEvent, failureKind: 'auth' },
    });
    expect(handlers.onKeyRotation).toHaveBeenCalledTimes(1);

    const checkPayload: KeyCheckPushPayload = { connectionId: 'c1', check: keyCheck };
    listeners.get('aiGateway.keyCheck')?.(checkPayload);
    expect(handlers.onKeyCheck).toHaveBeenCalledWith(checkPayload);
    listeners.get('aiGateway.keyCheck')?.({ connectionId: 'c1', check: null });
    expect(handlers.onKeyCheck).toHaveBeenLastCalledWith({ connectionId: 'c1', check: null });
    listeners.get('aiGateway.keyCheck')?.({ connectionId: 'c1', check: { status: 'bogus' } });
    expect(handlers.onKeyCheck).toHaveBeenCalledTimes(2);

    cleanup();
    expect(unsubscribes).toHaveLength(7);
    for (const unsubscribe of unsubscribes) {
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    }
  });
});
