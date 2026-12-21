import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWorkspaceMembershipFeed } from './workspace-membership-feed.js';
import { api } from '../../../api.js';
import type { InboundSourceDeps } from '../contract.js';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

type WatchCall = {
  query: unknown;
  args: unknown;
  onValue: (raw: unknown) => void;
  onError: (error: Error) => void;
};

/** Convex port fake: records each `onUpdate` call and one unsubscribe spy. */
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
  return createWorkspaceMembershipFeed(deps);
}

/** Subscribes one listener to a fake client, pushes one payload, and returns the listener spy. */
function deliverToListener(payload: unknown) {
  const client = createFakeWsClient();
  const feed = feedFor(client.wsClient);
  const listener = vi.fn();
  feed.subscribe(listener);
  client.watches[0]!.onValue(payload);
  return { listener, client, feed };
}

/** Returns the working dirs delivered for one payload, or undefined when the listener was not called. */
function deliver(payload: unknown): readonly string[] | undefined {
  const { listener } = deliverToListener(payload);
  return listener.mock.calls.length === 0 ? undefined : listener.mock.calls[0][0].workingDirs;
}

describe('workspace-membership feed parsing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards a valid string array unchanged', () => {
    expect(deliver(['/repo/a', '/repo/b/'])).toEqual(['/repo/a', '/repo/b/']);
  });

  it('forwards an empty array, because empty is a valid membership', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(deliver([])).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('skips a payload that is not an array, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(deliver({ workingDir: '/repo/a' })).toBeUndefined();
    expect(deliver(null)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('subscription error'));
  });

  it('skips an array that contains a non-string, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { listener } = deliverToListener(['/repo/a', 42]);

    expect(listener).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('workspace-membership feed subscription', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('subscribes to the registered working dirs query with the session and machine id', () => {
    const client = createFakeWsClient();
    const feed = feedFor(client.wsClient);

    feed.subscribe(vi.fn());

    // api.* builds a new reference on each access, so compare the Convex function name instead.
    expect(getFunctionName(client.watches[0]!.query as never)).toBe(
      getFunctionName(api.workspaces.listRegisteredWorkingDirsForMachine)
    );
    expect(client.watches[0]!.args).toEqual({
      sessionId: 'session-1',
      machineId: 'machine-1',
    });
  });

  it('stops callbacks and unsubscribes the client after unsubscribe', () => {
    const client = createFakeWsClient();
    const feed = feedFor(client.wsClient);
    const listener = vi.fn();

    const unsubscribe = feed.subscribe(listener);
    unsubscribe();
    client.watches[0]!.onValue(['/repo/a']);

    expect(client.unsubscribe).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('shares one watch and hands the current membership to a listener that joins later', () => {
    const client = createFakeWsClient();
    const feed = feedFor(client.wsClient);
    const first = vi.fn();
    const second = vi.fn();

    feed.subscribe(first);
    client.watches[0]!.onValue(['/repo/a']);
    expect(first).toHaveBeenCalledTimes(1);
    expect(client.onUpdate).toHaveBeenCalledTimes(1);

    feed.subscribe(second);
    expect(client.onUpdate).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith({ kind: 'snapshot', workingDirs: ['/repo/a'] });

    client.watches[0]!.onValue(['/repo/a', '/repo/b']);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('does not notify twice for an identical consecutive snapshot', () => {
    const client = createFakeWsClient();
    const feed = feedFor(client.wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    client.watches[0]!.onValue(['/repo/a']);
    client.watches[0]!.onValue(['/repo/a']);
    expect(listener).toHaveBeenCalledTimes(1);

    client.watches[0]!.onValue(['/repo/a', '/repo/b']);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('starts a new watch after the last listener leaves, with no stale backfill', () => {
    const client = createFakeWsClient();
    const feed = feedFor(client.wsClient);
    const listener = vi.fn();

    const unsubscribe = feed.subscribe(listener);
    client.watches[0]!.onValue(['/repo/a']);
    unsubscribe();
    expect(client.unsubscribe).toHaveBeenCalledTimes(1);

    client.onUpdate.mockImplementationOnce(
      (_query: unknown, _args: unknown, onValue: (raw: unknown) => void) => {
        client.watches.push({
          query: _query,
          args: _args,
          onValue,
          onError: () => {},
        });
        return client.unsubscribe;
      }
    );
    feed.subscribe(listener);
    expect(client.onUpdate).toHaveBeenCalledTimes(2);
    // The fresh watch has not fired yet: no stale membership is delivered.
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('the workspace service and the git-request source do not own the watch', () => {
    const serviceSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/services/workspace-service/service/workspace-service.ts'),
      'utf8'
    );
    expect(serviceSource).not.toMatch(/\.onUpdate\(/);
    expect(serviceSource).not.toContain('api.workspaces.listRegisteredWorkingDirsForMachine');

    const gitRequestSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/inbound/pending-rows/git-request.ts'),
      'utf8'
    );
    expect(gitRequestSource).not.toMatch(/\.onUpdate\([\s\S]*listRegisteredWorkingDirsForMachine/);
    expect(gitRequestSource).not.toContain('createWorkspaceMembershipSource');

    const feedSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/inbound/state-feed/workspace-membership-feed.ts'),
      'utf8'
    );
    expect(feedSource).toContain('api.workspaces.listRegisteredWorkingDirsForMachine');
  });
});
