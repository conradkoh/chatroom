import { describe, expect, it, vi } from 'vitest';

import { collectGatewayUsage, DEFAULT_USAGE_TIMEOUT_MS } from './usage-report.js';
import type { UsageProvider, UsageProviderOutcome, UsageProviderRegistry } from './usage-report.js';
import type { StoredConnection } from '../config/schema.js';

function connection(
  overrides: Partial<StoredConnection> & { id: string; apiKey: string }
): StoredConnection {
  return {
    label: overrides.label ?? overrides.id.toUpperCase(),
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function provider(
  id: string,
  label: string,
  fetchUsage: UsageProvider['fetchUsage']
): UsageProvider {
  return { id, label, fetchUsage };
}

function registryOf(
  providers: UsageProvider[],
  resolve: (connection: StoredConnection) => UsageProvider
): UsageProviderRegistry {
  return { providers, resolve };
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('collectGatewayUsage', () => {
  it('groups connections under the resolved provider in registry order and keeps snapshot order', async () => {
    const calls: string[] = [];
    const providerA = provider('provider-a', 'Provider A', async ({ apiKey }) => {
      calls.push(apiKey);
      return { kind: 'ok', meters: [{ name: 'rolling' }], httpStatus: 200 };
    });
    const providerB = provider('provider-b', 'Provider B', async () => ({
      kind: 'ok',
      meters: [{ name: 'weekly' }],
      httpStatus: 200,
    }));
    const first = connection({ id: 'c1', label: 'First', apiKey: 'key-c1', enabled: true });
    const second = connection({ id: 'c2', label: 'Second', apiKey: 'key-c2', enabled: false });
    const third = connection({ id: 'c3', label: 'Third', apiKey: 'key-c3', enabled: true });
    const registry = registryOf([providerA, providerB], (entry) =>
      entry.id === 'c2' ? providerB : providerA
    );

    const report = await collectGatewayUsage({
      connections: [first, second, third],
      registry,
      timeoutMs: 5000,
    });

    expect(report.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.providers).toEqual([
      {
        providerId: 'provider-a',
        label: 'Provider A',
        connections: [
          {
            connectionId: 'c1',
            label: 'First',
            enabled: true,
            status: 'ok',
            meters: [{ name: 'rolling' }],
            httpStatus: 200,
          },
          {
            connectionId: 'c3',
            label: 'Third',
            enabled: true,
            status: 'ok',
            meters: [{ name: 'rolling' }],
            httpStatus: 200,
          },
        ],
      },
      {
        providerId: 'provider-b',
        label: 'Provider B',
        connections: [
          {
            connectionId: 'c2',
            label: 'Second',
            enabled: false,
            status: 'ok',
            meters: [{ name: 'weekly' }],
            httpStatus: 200,
          },
        ],
      },
    ]);
    expect(calls.sort()).toEqual(['key-c1', 'key-c3']);
  });

  it('keeps registry order, omits providers without connections, and appends an unregistered resolved provider', async () => {
    const result: UsageProviderOutcome = { kind: 'ok', meters: [{ name: 'rolling' }] };
    const empty = provider('provider-empty', 'Provider Empty', async () => result);
    const registered = provider('provider-a', 'Provider A', async () => result);
    const unregistered = provider('provider-b', 'Provider B', async () => result);
    const registry = registryOf([empty, registered], (entry) =>
      entry.id === 'c2' ? unregistered : registered
    );
    const report = await collectGatewayUsage({
      connections: [
        connection({ id: 'c1', apiKey: 'key-c1' }),
        connection({ id: 'c2', apiKey: 'key-c2' }),
      ],
      registry,
      timeoutMs: 5000,
    });
    expect(report.providers.map((view) => view.providerId)).toEqual(['provider-a', 'provider-b']);
  });

  it('makes zero provider calls and returns no providers with zero connections', async () => {
    const fetchUsage = vi.fn(async (): Promise<UsageProviderOutcome> => ({
      kind: 'ok',
      meters: [],
    }));
    const providerA = provider('provider-a', 'Provider A', fetchUsage);
    const report = await collectGatewayUsage({
      connections: [],
      registry: registryOf([providerA], () => providerA),
      timeoutMs: DEFAULT_USAGE_TIMEOUT_MS,
    });
    expect(DEFAULT_USAGE_TIMEOUT_MS).toBe(5000);
    expect(fetchUsage).not.toHaveBeenCalled();
    expect(report.providers).toEqual([]);
    expect(Number.isFinite(Date.parse(report.fetchedAt))).toBe(true);
  });

  it('keeps every connection when one provider call fails and hides the thrown message', async () => {
    const providerA = provider('provider-a', 'Provider A', async ({ apiKey }) => {
      if (apiKey === 'key-throw') throw new Error('secret-provider-error');
      return { kind: 'unavailable', httpStatus: 500, reason: 'Upstream error (HTTP 500)' };
    });
    const connections = [
      connection({ id: 'c1', apiKey: 'key-ok' }),
      connection({ id: 'c2', apiKey: 'key-throw' }),
      connection({ id: 'c3', apiKey: 'key-out' }),
    ];
    const report = await collectGatewayUsage({
      connections,
      registry: registryOf([providerA], () => providerA),
      timeoutMs: 5000,
    });
    const views = report.providers[0]?.connections ?? [];
    expect(views.map((view) => view.connectionId)).toEqual(['c1', 'c2', 'c3']);
    expect(views[0]).toMatchObject({ status: 'unavailable', httpStatus: 500, meters: [] });
    expect(views[1]).toMatchObject({ status: 'unavailable', reason: 'Usage provider failed' });
    expect(views[2]).toMatchObject({
      status: 'unavailable',
      httpStatus: 500,
      reason: 'Upstream error (HTTP 500)',
    });
    expect(JSON.stringify(report)).not.toContain('secret-provider-error');
  });

  it('maps every outcome kind and the aborted outcome to connection views', async () => {
    const outcomes: Record<string, UsageProviderOutcome> = {
      'key-ok': {
        kind: 'ok',
        meters: [{ name: 'rolling', status: 'ok', percent: 30 }],
        httpStatus: 200,
      },
      'key-invalid': {
        kind: 'invalid_key',
        httpStatus: 401,
        reason: 'Invalid API key (HTTP 401)',
      },
      'key-not-covered': {
        kind: 'not_covered',
        httpStatus: 403,
        reason: 'Key is not covered by OpenCode Go (HTTP 403)',
      },
      'key-unavailable': {
        kind: 'unavailable',
        httpStatus: 500,
        reason: 'Upstream error (HTTP 500)',
      },
      'key-aborted': { kind: 'aborted' },
    };
    const providerA = provider(
      'provider-a',
      'Provider A',
      async ({ apiKey }) => outcomes[apiKey] ?? { kind: 'unavailable', reason: 'missing' }
    );
    const connections = Object.keys(outcomes).map((apiKey, index) =>
      connection({ id: `c${index}`, label: apiKey, apiKey })
    );
    const report = await collectGatewayUsage({
      connections,
      registry: registryOf([providerA], () => providerA),
      timeoutMs: 5000,
    });
    const views = report.providers[0]?.connections ?? [];
    expect(views).toEqual([
      {
        connectionId: 'c0',
        label: 'key-ok',
        enabled: true,
        status: 'ok',
        meters: [{ name: 'rolling', status: 'ok', percent: 30 }],
        httpStatus: 200,
      },
      {
        connectionId: 'c1',
        label: 'key-invalid',
        enabled: true,
        status: 'invalid_key',
        meters: [],
        httpStatus: 401,
        reason: 'Invalid API key (HTTP 401)',
      },
      {
        connectionId: 'c2',
        label: 'key-not-covered',
        enabled: true,
        status: 'not_covered',
        meters: [],
        httpStatus: 403,
        reason: 'Key is not covered by OpenCode Go (HTTP 403)',
      },
      {
        connectionId: 'c3',
        label: 'key-unavailable',
        enabled: true,
        status: 'unavailable',
        meters: [],
        httpStatus: 500,
        reason: 'Upstream error (HTTP 500)',
      },
      {
        connectionId: 'c4',
        label: 'key-aborted',
        enabled: true,
        status: 'unavailable',
        meters: [],
        reason: 'Request aborted',
      },
    ]);
    expect(views[0]).not.toHaveProperty('reason');
    expect(views[4]).not.toHaveProperty('httpStatus');
  });

  it('aborts in-flight probes when the provided signal aborts', async () => {
    let started = 0;
    const fetchUsage: UsageProvider['fetchUsage'] = ({ signal }) =>
      new Promise<UsageProviderOutcome>((resolve) => {
        started += 1;
        signal.addEventListener('abort', () => resolve({ kind: 'aborted' }), { once: true });
      });
    const providerA = provider('provider-a', 'Provider A', fetchUsage);
    const controller = new AbortController();
    const pending = collectGatewayUsage({
      connections: [
        connection({ id: 'c1', apiKey: 'key-c1' }),
        connection({ id: 'c2', apiKey: 'key-c2' }),
      ],
      registry: registryOf([providerA], () => providerA),
      timeoutMs: 5000,
      signal: controller.signal,
    });
    await waitForCondition(() => started === 2);
    controller.abort();
    const report = await pending;
    expect(report.providers[0]?.connections).toEqual([
      {
        connectionId: 'c1',
        label: 'C1',
        enabled: true,
        status: 'unavailable',
        meters: [],
        reason: 'Request aborted',
      },
      {
        connectionId: 'c2',
        label: 'C2',
        enabled: true,
        status: 'unavailable',
        meters: [],
        reason: 'Request aborted',
      },
    ]);
  });

  it('starts every probe before any probe resolves', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    const providerA = provider('provider-a', 'Provider A', async ({ apiKey }) => {
      started.push(apiKey);
      await gate;
      return { kind: 'unavailable', reason: 'Upstream error (HTTP 500)' };
    });
    const pending = collectGatewayUsage({
      connections: [
        connection({ id: 'c1', apiKey: 'key-c1' }),
        connection({ id: 'c2', apiKey: 'key-c2' }),
        connection({ id: 'c3', apiKey: 'key-c3' }),
      ],
      registry: registryOf([providerA], () => providerA),
      timeoutMs: 5000,
    });
    await waitForCondition(() => started.length === 3);
    expect(started).toEqual(['key-c1', 'key-c2', 'key-c3']);
    release();
    const report = await pending;
    expect(report.providers[0]?.connections).toHaveLength(3);
  });

  it('never includes an apiKey value in the report', async () => {
    const rawKey = 'sk-usage-report-secret-1234';
    const providerA = provider('provider-a', 'Provider A', async () => ({
      kind: 'ok',
      meters: [{ name: 'rolling', status: 'ok', percent: 30 }],
    }));
    const report = await collectGatewayUsage({
      connections: [connection({ id: 'c1', apiKey: rawKey })],
      registry: registryOf([providerA], () => providerA),
      timeoutMs: 5000,
    });
    expect(JSON.stringify(report)).not.toContain(rawKey);
    expect(JSON.stringify(report)).not.toContain('apiKey');
  });
});
