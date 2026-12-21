import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startFolderBrowse } from './start-folder-browse.js';
import { api } from '../../../api.js';

/** The subscription delivers whatever the backend sends, so the tests hand it raw payloads. */
type SubscriptionCallback = (payload: unknown) => void;

/**
 * End-to-end evidence for the daemon folder-browse path, with real filesystem and real service.
 * The only substitutions are the Convex client (subscription delivery) and the backend (mutation
 * sink). Both sit at the process boundary, so nothing internal is mocked.
 */
describe('startFolderBrowse', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chatroom-folder-browse-'));
    await mkdir(join(root, 'projects'));
    await writeFile(join(root, 'notes.txt'), 'x');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('lists a pending row from the filesystem and reports it through api.folderBrowse.reportListing', async () => {
    const reportListing = vi.fn(async (..._args: unknown[]) => ({ outcome: 'applied' }));
    const query = vi.fn();
    const backend = { mutation: reportListing, query };

    const unsubscribe = vi.fn();
    const callbacks: SubscriptionCallback[] = [];
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onUpdateCallback: SubscriptionCallback) => {
        callbacks.push(onUpdateCallback);
        return unsubscribe;
      }
    );

    const handle = startFolderBrowse({
      sessionId: 's1',
      machineId: 'm1',
      backend,
      wsClient: { onUpdate } as never,
    });

    expect(onUpdate).toHaveBeenCalledOnce();
    const [subscribedFn, subscribedArgs] = onUpdate.mock.calls[0] ?? [];
    expect(getFunctionName(subscribedFn as never)).toBe(
      getFunctionName(api.folderBrowse.daemonPending)
    );
    expect(subscribedArgs).toEqual({ sessionId: 's1', machineId: 'm1' });

    callbacks[0]?.([
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'listing',
        path: root,
        showHidden: false,
        filter: null,
        query: null,
        kind: null,
      },
    ]);

    await vi.waitFor(() => expect(reportListing).toHaveBeenCalledOnce());
    expect(getFunctionName(reportListing.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.folderBrowse.reportListing)
    );
    expect(reportListing.mock.calls[0]?.[1]).toEqual({
      sessionId: 's1',
      machineId: 'm1',
      browseId: 'b1',
      navSeq: 1,
      result: {
        kind: 'listing',
        path: root,
        parentPath: dirname(root),
        entries: [{ name: 'projects' }],
        dirCount: 1,
        fileCount: 1,
        hiddenCount: 0,
        complete: true,
      },
    });
    // Nothing reads the machine command inbox: the backend is only ever used to report.
    expect(query).not.toHaveBeenCalled();

    handle.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();

    callbacks[0]?.([
      {
        browseId: 'b1',
        navSeq: 2,
        request: 'listing',
        path: root,
        showHidden: false,
        filter: null,
        query: null,
        kind: null,
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reportListing).toHaveBeenCalledOnce();
  });

  it('searches a pending search row and reports the result through api.folderBrowse.reportListing', async () => {
    const reportListing = vi.fn(async (..._args: unknown[]) => ({ outcome: 'applied' }));
    const query = vi.fn();
    const backend = { mutation: reportListing, query };

    const unsubscribe = vi.fn();
    const callbacks: SubscriptionCallback[] = [];
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onUpdateCallback: SubscriptionCallback) => {
        callbacks.push(onUpdateCallback);
        return unsubscribe;
      }
    );

    const handle = startFolderBrowse({
      sessionId: 's1',
      machineId: 'm1',
      backend,
      wsClient: { onUpdate } as never,
    });

    callbacks[0]?.([
      {
        browseId: 'b2',
        navSeq: 1,
        request: 'search',
        path: root,
        showHidden: false,
        filter: null,
        query: 'proj',
        kind: 'folder',
      },
    ]);

    await vi.waitFor(() => expect(reportListing).toHaveBeenCalledOnce());
    expect(getFunctionName(reportListing.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.folderBrowse.reportListing)
    );
    const stats = await lstat(join(root, 'projects'));
    expect(reportListing.mock.calls[0]?.[1]).toEqual({
      sessionId: 's1',
      machineId: 'm1',
      browseId: 'b2',
      navSeq: 1,
      result: {
        kind: 'search',
        results: [
          {
            name: 'projects',
            path: join(root, 'projects'),
            parentPath: root,
            kind: 'folder',
            createdAt: stats.birthtimeMs > 0 ? Math.trunc(stats.birthtimeMs) : null,
            modifiedAt: Math.trunc(stats.mtimeMs),
          },
        ],
        complete: true,
        truncated: false,
      },
    });
    expect(query).not.toHaveBeenCalled();

    handle.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('ignores a payload that is not a list of pending rows and keeps serving', async () => {
    const reportListing = vi.fn(async (..._args: unknown[]) => ({ outcome: 'applied' }));
    const query = vi.fn();
    const backend = { mutation: reportListing, query };

    const unsubscribe = vi.fn();
    const callbacks: SubscriptionCallback[] = [];
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onUpdateCallback: SubscriptionCallback) => {
        callbacks.push(onUpdateCallback);
        return unsubscribe;
      }
    );

    const handle = startFolderBrowse({
      sessionId: 's1',
      machineId: 'm1',
      backend,
      wsClient: { onUpdate } as never,
    });

    callbacks[0]?.(null);
    callbacks[0]?.({ rows: [] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reportListing).not.toHaveBeenCalled();

    callbacks[0]?.([
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'listing',
        path: root,
        showHidden: false,
        filter: null,
      },
    ]);
    await vi.waitFor(() => expect(reportListing).toHaveBeenCalledOnce());
    expect(reportListing.mock.calls[0]?.[1]).toMatchObject({ browseId: 'b1' });

    handle.stop();
  });

  it('logs and skips a malformed pending row and serves the valid row beside it', async () => {
    const reportListing = vi.fn(async (..._args: unknown[]) => ({ outcome: 'applied' }));
    const query = vi.fn();
    const backend = { mutation: reportListing, query };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unsubscribe = vi.fn();
    const callbacks: SubscriptionCallback[] = [];
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onUpdateCallback: SubscriptionCallback) => {
        callbacks.push(onUpdateCallback);
        return unsubscribe;
      }
    );

    const handle = startFolderBrowse({
      sessionId: 's1',
      machineId: 'm1',
      backend,
      wsClient: { onUpdate } as never,
    });

    callbacks[0]?.([
      // A search row with no query cannot be served: it is logged and dropped, never reported.
      {
        browseId: 'b1',
        navSeq: 1,
        request: 'search',
        path: root,
        showHidden: false,
        query: null,
        kind: 'folder',
      },
      {
        browseId: 'b2',
        navSeq: 1,
        request: 'listing',
        path: root,
        showHidden: false,
        filter: null,
      },
    ]);

    await vi.waitFor(() => expect(reportListing).toHaveBeenCalledOnce());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pending row ignored'));
    expect(reportListing.mock.calls[0]?.[1]).toMatchObject({ browseId: 'b2' });

    handle.stop();
  });
});
