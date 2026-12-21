import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parsePendingRows, startFolderBrowseSubscriber } from './folder-browse.js';
import { api } from '../../../api.js';
import type { InboundSourceDeps } from '../contract.js';

type WatchCall = {
  query: unknown;
  args: unknown;
  onValue: (raw: unknown) => void;
  onError: (error: Error) => void;
};

/** Convex port fake: records the subscription and lets the test push raw payloads. */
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

function startWith(client: ReturnType<typeof createFakeWsClient>) {
  const onPending = vi.fn();
  const deps: InboundSourceDeps = {
    wsClient: client.wsClient,
    sessionId: 'session-1',
    machineId: 'machine-1',
  };
  const handle = startFolderBrowseSubscriber(deps, onPending);
  return { handle, onPending };
}

describe('startFolderBrowseSubscriber', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('subscribes to daemonPending and delivers parsed rows to the handler', () => {
    const client = createFakeWsClient();
    const { handle, onPending } = startWith(client);

    expect(getFunctionName(client.watches[0]!.query as never)).toBe(
      getFunctionName(api.folderBrowse.daemonPending as never)
    );
    expect(client.watches[0]!.args).toEqual({ sessionId: 'session-1', machineId: 'machine-1' });

    client.watches[0]!.onValue([
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'listing',
        path: '/repo',
        showHidden: false,
        filter: null,
      },
    ]);

    expect(onPending).toHaveBeenCalledOnce();
    expect(onPending).toHaveBeenCalledWith([
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'listing',
        path: '/repo',
        showHidden: false,
        filter: null,
      },
    ]);
    handle.stop();
  });

  it('keeps the previous snapshot when the payload is not an array', () => {
    const client = createFakeWsClient();
    const { handle, onPending } = startWith(client);

    client.watches[0]!.onValue(null);
    client.watches[0]!.onValue({ rows: [] });

    expect(onPending).not.toHaveBeenCalled();
    handle.stop();
  });

  it('logs and skips a malformed row and serves the valid row beside it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = createFakeWsClient();
    const { handle, onPending } = startWith(client);

    client.watches[0]!.onValue([
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'search',
        path: '/repo',
        showHidden: false,
        query: null,
        kind: 'folder',
      },
      {
        browseId: 'b2',
        navSeq: 1,
        request: 'listing',
        path: '/repo',
        showHidden: false,
        filter: null,
      },
    ]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pending row ignored'));
    expect(onPending).toHaveBeenCalledWith([
      {
        browseId: 'b2',
        navSeq: 1,
        request: 'listing',
        path: '/repo',
        showHidden: false,
        filter: null,
      },
    ]);
    handle.stop();
  });

  it('unsubscribes on stop and warns on a watch error', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = createFakeWsClient();
    const { handle } = startWith(client);

    client.watches[0]!.onError(new Error('socket closed'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('socket closed'));

    handle.stop();
    expect(client.unsubscribe).toHaveBeenCalledOnce();
  });

  it('parsePendingRows returns null for a non-array payload', () => {
    expect(parsePendingRows(null)).toBeNull();
    expect(parsePendingRows([])).toEqual([]);
  });
});
