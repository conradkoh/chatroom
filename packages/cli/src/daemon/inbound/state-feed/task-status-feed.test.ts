import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { describe, expect, it, vi } from 'vitest';

import { createTaskStatusFeed } from './task-status-feed.js';
import { api } from '../../../api.js';
import type { InboundSourceDeps } from '../contract.js';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** One valid `daemon.taskStatus.listActive` row. */
function activeRow(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: 'builder',
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    ...overrides,
  };
}

type WatchCall = {
  query: unknown;
  args: unknown;
  onValue: (raw: unknown) => void;
  onError: (error: Error) => void;
};

/** Convex port fake: captures each `onUpdate` call and one unsubscribe spy. */
function createFakeWsClient() {
  const watches: WatchCall[] = [];
  const unsubscribe = vi.fn();
  const onUpdate = vi.fn(
    (
      query: unknown,
      args: unknown,
      onValue: (raw: unknown) => void,
      onError: (error: Error) => void
    ) => {
      watches.push({ query, args, onValue, onError });
      return unsubscribe;
    }
  );
  return {
    wsClient: { onUpdate } as unknown as ConvexClient,
    onUpdate,
    unsubscribe,
    watches,
  };
}

function feedFor(wsClient: ConvexClient) {
  const deps: InboundSourceDeps = {
    wsClient,
    sessionId: 'session-1',
    machineId: 'machine-1',
  };
  return createTaskStatusFeed(deps);
}

describe('createTaskStatusFeed', () => {
  it('starts one watch for the first listener and publishes a snapshot', () => {
    const { wsClient, onUpdate, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();

    expect(onUpdate).not.toHaveBeenCalled();
    feed.subscribe(listener);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(getFunctionName(watches[0]!.query as never)).toBe(
      getFunctionName(api.daemon.taskStatus.listActive as never)
    );
    expect(watches[0]!.args).toEqual({ sessionId: 'session-1', machineId: 'machine-1' });

    watches[0]!.onValue([activeRow()]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'snapshot',
        tasks: [expect.objectContaining({ taskId: 'task-1' })],
      })
    );
  });

  it('warns on an invalid payload and does not notify', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const feed = feedFor(wsClient);
      const listener = vi.fn();
      feed.subscribe(listener);

      watches[0]!.onValue([activeRow({ status: 'completed' })]);

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Invalid daemon.taskStatus.listActive payload')
      );
      expect(listener).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('does not notify twice for an identical consecutive snapshot', () => {
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    watches[0]!.onValue([activeRow()]);
    watches[0]!.onValue([activeRow()]);
    expect(listener).toHaveBeenCalledTimes(1);

    watches[0]!.onValue([activeRow({ updatedAt: 3_000 })]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('shares one watch across listeners, stops at zero, and starts a new watch later', () => {
    const { wsClient, onUpdate, unsubscribe, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const first = vi.fn();
    const second = vi.fn();

    const offFirst = feed.subscribe(first);
    const offSecond = feed.subscribe(second);
    expect(onUpdate).toHaveBeenCalledTimes(1);

    offFirst();
    expect(unsubscribe).not.toHaveBeenCalled();
    watches[0]!.onValue([activeRow()]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    offSecond();
    offSecond();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    feed.subscribe(first);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('warns on a watch error and keeps the subscription live', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const feed = feedFor(wsClient);
      const listener = vi.fn();
      feed.subscribe(listener);

      watches[0]!.onError(new Error('socket closed'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('socket closed'));

      watches[0]!.onValue([activeRow()]);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('task-service does not own the watch, and task-status-feed owns the query', () => {
    const serviceSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/services/task-service/service/task-service.ts'),
      'utf8'
    );
    expect(serviceSource).not.toMatch(/\.onUpdate\(/);
    expect(serviceSource).not.toContain('api.daemon.taskStatus.listActive');

    const feedSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/inbound/state-feed/task-status-feed.ts'),
      'utf8'
    );
    expect(feedSource).toContain('api.daemon.taskStatus.listActive');
  });
});
