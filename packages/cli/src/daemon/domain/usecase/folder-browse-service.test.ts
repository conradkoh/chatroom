import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createFolderBrowseService,
  type FolderBrowseServicePorts,
  type PendingFolderBrowse,
} from './folder-browse-service.js';
import type { ListBrowseDirectoryResult } from '../../../infrastructure/local-actions/list-browse-directory.js';
import type { SearchBrowseEntriesResult } from '../../../infrastructure/local-actions/search-browse-entries.js';

function row(overrides: Partial<PendingFolderBrowse> = {}): PendingFolderBrowse {
  return {
    browseId: 'b1',
    navSeq: 1,
    request: 'listing',
    path: '/tmp',
    showHidden: false,
    filter: null,
    query: null,
    kind: null,
    ...overrides,
  };
}

function searchRow(overrides: Partial<PendingFolderBrowse> = {}): PendingFolderBrowse {
  return row({ request: 'search', path: '/tmp', query: 'alpha', kind: 'folder', ...overrides });
}

function searchResult(path = '/tmp'): SearchBrowseEntriesResult {
  return {
    kind: 'search',
    results: [
      {
        name: 'alpha',
        path: `${path}/alpha`,
        parentPath: path,
        kind: 'folder',
        createdAt: null,
        modifiedAt: 1_700_000_000_000,
      },
    ],
    complete: true,
    truncated: false,
  };
}

function listing(path = '/tmp'): ListBrowseDirectoryResult {
  return {
    kind: 'listing',
    path,
    parentPath: '/',
    entries: [{ name: 'alpha' }],
    dirCount: 1,
    fileCount: 0,
    hiddenCount: 0,
    complete: true,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drains pending microtasks so chained awaits in the service reach their next suspension point. */
async function settle(times = 32): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function createPorts(overrides: Partial<FolderBrowseServicePorts> = {}): FolderBrowseServicePorts {
  return {
    listDirectory: vi.fn(async () => listing()),
    searchDirectory: vi.fn(async (input) => searchResult(input.rootPath)),
    reportListing: vi.fn(async () => ({ outcome: 'applied' })),
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createFolderBrowseService', () => {
  it('lists a pending row once and reports it', async () => {
    const ports = createPorts({
      listDirectory: vi.fn(async (input) => listing(input.path ?? '')),
    });
    const service = createFolderBrowseService(ports);

    service.onPending([row({ navSeq: 4, path: '/tmp/work' })]);
    service.onPending([row({ navSeq: 4, path: '/tmp/work' })]);
    await settle();

    expect(ports.listDirectory).toHaveBeenCalledOnce();
    expect(ports.listDirectory).toHaveBeenCalledWith({
      path: '/tmp/work',
      showHidden: false,
      filter: null,
    });
    expect(ports.searchDirectory).not.toHaveBeenCalled();
    expect(ports.reportListing).toHaveBeenCalledOnce();
    expect(ports.reportListing).toHaveBeenCalledWith({
      browseId: 'b1',
      navSeq: 4,
      result: listing('/tmp/work'),
    });
  });

  it('searches a pending search row and reports the result', async () => {
    const ports = createPorts({
      searchDirectory: vi.fn(async (input) => searchResult(input.rootPath)),
    });
    const service = createFolderBrowseService(ports);

    const search = searchRow({
      navSeq: 3,
      path: '/tmp/work',
      query: 'alpha',
      showHidden: true,
      kind: 'file',
    });
    service.onPending([search]);
    service.onPending([search]);
    await settle();

    expect(ports.searchDirectory).toHaveBeenCalledOnce();
    expect(ports.searchDirectory).toHaveBeenCalledWith({
      rootPath: '/tmp/work',
      query: 'alpha',
      showHidden: true,
      kind: 'file',
    });
    expect(ports.listDirectory).not.toHaveBeenCalled();
    expect(ports.reportListing).toHaveBeenCalledWith({
      browseId: 'b1',
      navSeq: 3,
      result: searchResult('/tmp/work'),
    });
  });

  it('logs and skips a search row with a null path, query or kind', async () => {
    const ports = createPorts();
    const service = createFolderBrowseService(ports);

    service.onPending([
      searchRow({ browseId: 'b1', path: null }),
      searchRow({ browseId: 'b2', query: null }),
      searchRow({ browseId: 'b3', kind: null }),
    ]);
    await settle();

    expect(ports.searchDirectory).not.toHaveBeenCalled();
    expect(ports.reportListing).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('missing path, query or kind')
    );
  });

  it('a newer navSeq supersedes a queued request of the other kind', async () => {
    const gate = deferred<void>();
    const ports = createPorts({
      listDirectory: vi.fn(async (input) => {
        await gate.promise;
        return listing(input.path ?? '');
      }),
      searchDirectory: vi.fn(async (input) => {
        await gate.promise;
        return searchResult(input.rootPath);
      }),
    });
    const service = createFolderBrowseService(ports, { concurrency: 1 });

    service.onPending([row({ navSeq: 1, path: '/v1' })]);
    service.onPending([searchRow({ navSeq: 2, path: '/v2' })]);
    service.onPending([row({ navSeq: 3, path: '/v3' })]);
    gate.resolve();
    await settle();

    expect(ports.listDirectory).toHaveBeenCalledTimes(2);
    expect(ports.searchDirectory).not.toHaveBeenCalled();
    const reported = vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.navSeq);
    expect(reported).toEqual([1, 3]);
  });

  it('retries a rejected search report once', async () => {
    vi.useFakeTimers();
    const ports = createPorts({
      reportListing: vi
        .fn()
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({ outcome: 'applied' }),
    });
    const service = createFolderBrowseService(ports, { reportRetryDelayMs: 1_000 });

    service.onPending([searchRow()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ports.reportListing).toHaveBeenCalledOnce();
    expect(vi.mocked(ports.reportListing).mock.calls[0]?.[0].result.kind).toBe('search');

    await vi.advanceTimersByTimeAsync(1_000);
    expect(ports.reportListing).toHaveBeenCalledTimes(2);
  });

  it('keeps serving when a search rejects', async () => {
    const ports = createPorts({
      searchDirectory: vi
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(searchResult('/later')),
    });
    const service = createFolderBrowseService(ports);

    service.onPending([searchRow({ browseId: 'b1' })]);
    await settle();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Folder browse search failed')
    );

    service.onPending([
      searchRow({ browseId: 'b1' }),
      searchRow({ browseId: 'b2', path: '/later' }),
    ]);
    await settle();

    expect(vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.browseId)).toEqual([
      'b2',
    ]);
  });

  it('a newer navSeq supersedes a queued one', async () => {
    const gate = deferred<void>();
    const listedPaths: string[] = [];
    const ports = createPorts({
      listDirectory: vi.fn(async (input) => {
        listedPaths.push(input.path ?? '');
        await gate.promise;
        return listing(input.path ?? '');
      }),
    });
    const service = createFolderBrowseService(ports, { concurrency: 1 });

    service.onPending([row({ navSeq: 1, path: '/v1' })]);
    service.onPending([row({ navSeq: 2, path: '/v2' })]);
    service.onPending([row({ navSeq: 3, path: '/v3' })]);
    gate.resolve();
    await settle();

    expect(listedPaths).toEqual(['/v1', '/v3']);
    const reportedSeqs = vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.navSeq);
    expect(reportedSeqs).toEqual([1, 3]);
  });

  it('keeps one active listing per browse and runs the newest after it finishes', async () => {
    const gate = deferred<ListBrowseDirectoryResult>();
    const listedPaths: string[] = [];
    const ports = createPorts({
      listDirectory: vi.fn((input) => {
        listedPaths.push(input.path ?? '');
        if (listedPaths.length === 1) return gate.promise;
        return Promise.resolve(listing(input.path ?? ''));
      }),
    });
    const service = createFolderBrowseService(ports); // default concurrency: 2

    service.onPending([row({ navSeq: 1, path: '/v1' })]);
    await settle();
    service.onPending([row({ navSeq: 2, path: '/v2' })]);
    await settle();

    // The newer navSeq waits: only one listing runs for this browse, even with a free slot.
    expect(ports.listDirectory).toHaveBeenCalledOnce();

    gate.resolve(listing('/v1'));
    await settle();

    expect(listedPaths).toEqual(['/v1', '/v2']);
    expect(vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.navSeq)).toEqual([1, 2]);
  });

  it('drops a queued newer navSeq when the browse leaves the snapshot mid-run', async () => {
    const gate = deferred<ListBrowseDirectoryResult>();
    const ports = createPorts({ listDirectory: vi.fn(() => gate.promise) });
    const service = createFolderBrowseService(ports);

    service.onPending([row({ navSeq: 1 })]);
    await settle();
    service.onPending([row({ navSeq: 2, path: '/v2' })]);
    service.onPending([]);
    gate.resolve(listing());
    await settle();

    expect(ports.listDirectory).toHaveBeenCalledOnce();
    expect(ports.reportListing).not.toHaveBeenCalled();
  });

  it('runs at most two listings at once', async () => {
    const gates: ReturnType<typeof deferred<ListBrowseDirectoryResult>>[] = [];
    const ports = createPorts({
      listDirectory: vi.fn(() => {
        const gate = deferred<ListBrowseDirectoryResult>();
        gates.push(gate);
        return gate.promise;
      }),
    });
    const service = createFolderBrowseService(ports);

    service.onPending([row({ browseId: 'b1' }), row({ browseId: 'b2' }), row({ browseId: 'b3' })]);
    await settle();
    expect(ports.listDirectory).toHaveBeenCalledTimes(2);

    gates[0]?.resolve(listing());
    await settle();
    expect(ports.listDirectory).toHaveBeenCalledTimes(3);

    gates[1]?.resolve(listing());
    gates[2]?.resolve(listing());
    await settle();
  });

  it('drops queued work when the browse leaves the snapshot', async () => {
    const gate = deferred<void>();
    const ports = createPorts({
      listDirectory: vi.fn(async (input) => {
        await gate.promise;
        return listing(input.path ?? '');
      }),
    });
    const service = createFolderBrowseService(ports, { concurrency: 1 });

    service.onPending([row({ browseId: 'b1' }), row({ browseId: 'b2' })]);
    service.onPending([row({ browseId: 'b1' })]);
    gate.resolve();
    await settle();

    expect(ports.listDirectory).toHaveBeenCalledOnce();
    expect(vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.browseId)).toEqual([
      'b1',
    ]);
  });

  it('does not report a listing whose browse left the snapshot', async () => {
    const gate = deferred<ListBrowseDirectoryResult>();
    const ports = createPorts({ listDirectory: vi.fn(() => gate.promise) });
    const service = createFolderBrowseService(ports);

    service.onPending([row()]);
    await settle();
    service.onPending([]);
    gate.resolve(listing());
    await settle();

    expect(ports.reportListing).not.toHaveBeenCalled();
  });

  it('retries a rejected report once', async () => {
    vi.useFakeTimers();
    const ports = createPorts({
      reportListing: vi
        .fn()
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({ outcome: 'applied' }),
    });
    const service = createFolderBrowseService(ports, { reportRetryDelayMs: 1_000 });

    service.onPending([row()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ports.reportListing).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(ports.reportListing).toHaveBeenCalledTimes(2);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('gives up after the single retry and warns', async () => {
    vi.useFakeTimers();
    const ports = createPorts({
      reportListing: vi.fn().mockRejectedValue(new Error('network down')),
    });
    const service = createFolderBrowseService(ports, { reportRetryDelayMs: 1_000 });

    service.onPending([row()]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(ports.reportListing).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Folder browse report failed')
    );
  });

  it.each(['stale', 'not_found'] as const)(
    'ignores a %s outcome without retrying',
    async (outcome) => {
      const ports = createPorts({
        reportListing: vi.fn(async () => ({ outcome })),
      });
      const service = createFolderBrowseService(ports);

      service.onPending([row()]);
      await settle();

      expect(ports.reportListing).toHaveBeenCalledOnce();
      expect(console.debug).toHaveBeenCalledWith(expect.stringContaining(outcome));
      expect(console.warn).not.toHaveBeenCalled();
    }
  );

  it('stop cancels a report retry that is waiting out its delay', async () => {
    vi.useFakeTimers();
    const ports = createPorts({
      reportListing: vi.fn().mockRejectedValue(new Error('network down')),
    });
    const service = createFolderBrowseService(ports, { reportRetryDelayMs: 1_000 });

    service.onPending([row()]);
    await vi.advanceTimersByTimeAsync(0);
    service.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(ports.reportListing).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps serving when a listing rejects', async () => {
    const ports = createPorts({
      listDirectory: vi
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(listing('/later')),
    });
    const service = createFolderBrowseService(ports);

    service.onPending([row({ browseId: 'b1' })]);
    await settle();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Folder browse listing failed')
    );

    service.onPending([row({ browseId: 'b1' }), row({ browseId: 'b2', path: '/later' })]);
    await settle();

    expect(vi.mocked(ports.reportListing).mock.calls.map(([args]) => args.browseId)).toEqual([
      'b2',
    ]);
  });

  it('stop cancels queued work and ignores later snapshots', async () => {
    const gate = deferred<void>();
    const ports = createPorts({
      listDirectory: vi.fn(async (input) => {
        await gate.promise;
        return listing(input.path ?? '');
      }),
    });
    const service = createFolderBrowseService(ports, { concurrency: 1 });

    service.onPending([row({ browseId: 'b1' }), row({ browseId: 'b2' })]);
    service.stop();
    gate.resolve();
    await settle();

    expect(ports.listDirectory).toHaveBeenCalledOnce();
    expect(ports.reportListing).not.toHaveBeenCalled();

    service.onPending([row({ browseId: 'b3' })]);
    await settle();
    expect(ports.listDirectory).toHaveBeenCalledOnce();
  });
});
