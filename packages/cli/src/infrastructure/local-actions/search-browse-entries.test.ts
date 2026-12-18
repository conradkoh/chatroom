import { lstat, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import type * as Os from 'node:os';
import { join } from 'node:path';

import { FOLDER_BROWSE_MAX_SEARCH_RESULTS } from '@workspace/shared/domain/folder-browse';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEARCH_LIMITS, searchBrowseEntries } from './search-browse-entries.js';
import type { SearchBrowseEntriesResult } from './search-browse-entries.js';

const realFs = vi.hoisted(() => ({
  lstat: undefined as unknown as typeof FsPromises.lstat,
  readdir: undefined as unknown as typeof FsPromises.readdir,
  stat: undefined as unknown as typeof FsPromises.stat,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  realFs.lstat = actual.lstat;
  realFs.readdir = actual.readdir;
  realFs.stat = actual.stat;
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    readdir: vi.fn(actual.readdir),
    stat: vi.fn(actual.stat),
  };
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>();
  return { ...actual, platform: vi.fn(() => 'darwin') };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(lstat).mockImplementation(realFs.lstat);
  vi.mocked(readdir).mockImplementation(realFs.readdir);
  vi.mocked(stat).mockImplementation(realFs.stat);
  vi.mocked(platform).mockImplementation(() => 'darwin');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function permissionError(message: string): Error {
  return Object.assign(new Error(message), { code: 'EACCES' });
}

async function createRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'chatroom-search-'));
}

function expectSearch(result: SearchBrowseEntriesResult) {
  if (result.kind !== 'search') throw new Error(`expected search, got ${result.kind}`);
  return result;
}

function fakeDirent(name: string, isDirectory = true) {
  return { name, isDirectory: () => isDirectory, isFile: () => !isDirectory };
}

/** Relative path of every result, for order assertions. */
function relativeNames(root: string, result: SearchBrowseEntriesResult): string[] {
  return expectSearch(result).results.map((entry) => entry.path.slice(root.length + 1));
}

describe('searchBrowseEntries', () => {
  it('returns directories only for a folder search and files only for a file search', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'project-alpha'));
      await mkdir(join(root, 'project-beta'));
      await mkdir(join(root, 'other'));
      await writeFile(join(root, 'project-notes.md'), 'x');

      const folders = await searchBrowseEntries({
        rootPath: root,
        query: 'project',
        showHidden: false,
        kind: 'folder',
      });
      expect(folders).toMatchObject({ kind: 'search', complete: true, truncated: false });
      expect(expectSearch(folders).results).toEqual([
        expect.objectContaining({
          name: 'project-alpha',
          path: join(root, 'project-alpha'),
          parentPath: root,
          kind: 'folder',
        }),
        expect.objectContaining({ name: 'project-beta', kind: 'folder' }),
      ]);

      const files = await searchBrowseEntries({
        rootPath: root,
        query: 'project',
        showHidden: false,
        kind: 'file',
      });
      const fileResults = expectSearch(files).results;
      expect(fileResults).toHaveLength(1);
      expect(fileResults[0]).toMatchObject({
        name: 'project-notes.md',
        path: join(root, 'project-notes.md'),
        parentPath: root,
        kind: 'file',
      });
      expect(Number.isInteger(fileResults[0]?.modifiedAt)).toBe(true);
      expect(
        fileResults[0]?.createdAt === null || Number.isInteger(fileResults[0]?.createdAt)
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('never returns or follows a symbolic link', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    try {
      await mkdir(join(root, 'match-real'));
      await mkdir(join(outside, 'match-nested'));
      await writeFile(join(root, 'match-file.txt'), 'x');
      await symlink(outside, join(root, 'match-link'), 'dir');
      await symlink(join(root, 'match-file.txt'), join(root, 'match-link-file'), 'file');

      const folders = await searchBrowseEntries({
        rootPath: root,
        query: 'match',
        showHidden: false,
        kind: 'folder',
      });
      expect(relativeNames(root, folders)).toEqual(['match-real']);

      const files = await searchBrowseEntries({
        rootPath: root,
        query: 'match',
        showHidden: false,
        kind: 'file',
      });
      expect(relativeNames(root, files)).toEqual(['match-file.txt']);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('ranks exact, then prefix, then substring, then depth, name, and full path', async () => {
    const root = await createRoot();
    try {
      for (const path of [
        'alpha',
        'alpha/alpha',
        'alpha/alpha-one',
        'alpha-one',
        'alpha-one-two',
        'my-alpha',
        'beta/alpha',
      ]) {
        await mkdir(join(root, path), { recursive: true });
      }

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'ALPHA',
        showHidden: false,
        kind: 'folder',
      });

      expect(relativeNames(root, result)).toEqual([
        'alpha',
        'alpha/alpha',
        'beta/alpha',
        'alpha-one',
        'alpha-one-two',
        'alpha/alpha-one',
        'my-alpha',
      ]);
      // The same filesystem state gives the same list in the same order.
      const repeat = await searchBrowseEntries({
        rootPath: root,
        query: 'ALPHA',
        showHidden: false,
        kind: 'folder',
      });
      expect(repeat).toEqual(result);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('caps the results at 10 and sets truncated when more matched', async () => {
    const root = await createRoot();
    try {
      for (let index = 1; index <= 12; index += 1) {
        await mkdir(join(root, `hit-${String(index).padStart(2, '0')}`));
      }

      const result = expectSearch(
        await searchBrowseEntries({
          rootPath: root,
          query: 'hit',
          showHidden: false,
          kind: 'folder',
        })
      );

      expect(FOLDER_BROWSE_MAX_SEARCH_RESULTS).toBe(10);
      expect(result.results).toHaveLength(10);
      expect(result.results.map((entry) => entry.name)).toEqual([
        'hit-01',
        'hit-02',
        'hit-03',
        'hit-04',
        'hit-05',
        'hit-06',
        'hit-07',
        'hit-08',
        'hit-09',
        'hit-10',
      ]);
      expect(result.truncated).toBe(true);
      expect(result.complete).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not set truncated when exactly 10 matched', async () => {
    const root = await createRoot();
    try {
      for (let index = 1; index <= 10; index += 1) {
        await mkdir(join(root, `hit-${String(index).padStart(2, '0')}`));
      }

      const result = expectSearch(
        await searchBrowseEntries({
          rootPath: root,
          query: 'hit',
          showHidden: false,
          kind: 'folder',
        })
      );

      expect(result.results).toHaveLength(10);
      expect(result.truncated).toBe(false);
      expect(result.complete).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('finds matches at relative depths 1 to 6 and marks the walk incomplete past depth 6', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit', 'hit', 'hit', 'hit', 'hit', 'hit'), { recursive: true });

      const shallow = expectSearch(
        await searchBrowseEntries({
          rootPath: root,
          query: 'hit',
          showHidden: false,
          kind: 'folder',
        })
      );
      expect(shallow.results).toHaveLength(6);
      expect(shallow.complete).toBe(true);

      // An eligible entry inside the depth-6 directory is past the bound.
      const deepRoot = await createRoot();
      try {
        await mkdir(join(deepRoot, 'hit', 'hit', 'hit', 'hit', 'hit', 'hit', 'deep-hit'), {
          recursive: true,
        });

        const deep = expectSearch(
          await searchBrowseEntries({
            rootPath: deepRoot,
            query: 'hit',
            showHidden: false,
            kind: 'folder',
          })
        );
        expect(deep.results).toHaveLength(6);
        expect(deep.results.map((entry) => entry.path.slice(deepRoot.length + 1))).toEqual([
          'hit',
          'hit/hit',
          'hit/hit/hit',
          'hit/hit/hit/hit',
          'hit/hit/hit/hit/hit',
          'hit/hit/hit/hit/hit/hit',
        ]);
        expect(deep.complete).toBe(false);
      } finally {
        await rm(deepRoot, { recursive: true, force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips dot-named entries unless showHidden, and never applies that rule to the root', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, '.hidden-hit'));
      await mkdir(join(root, '.hidden-dir', 'hit-inside'), { recursive: true });
      await mkdir(join(root, 'hit-visible'));

      const hiddenOff = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });
      expect(relativeNames(root, hiddenOff)).toEqual(['hit-visible']);

      const hiddenOn = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: true,
        kind: 'folder',
      });
      expect(relativeNames(root, hiddenOn)).toEqual([
        'hit-visible',
        '.hidden-dir/hit-inside',
        '.hidden-hit',
      ]);

      const dotRoot = join(root, '.hidden-root');
      await mkdir(join(dotRoot, 'hit-child'), { recursive: true });
      const underDotRoot = await searchBrowseEntries({
        rootPath: dotRoot,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });
      expect(relativeNames(dotRoot, underDotRoot)).toEqual(['hit-child']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips SKIP_DIR_NAMES directories but not a root with that name', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'node-project'));
      await mkdir(join(root, 'node_modules', 'node-inside'), { recursive: true });
      await mkdir(join(root, 'vendor', 'node-vendor'), { recursive: true });

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'node',
        showHidden: true,
        kind: 'folder',
      });
      expect(relativeNames(root, result)).toEqual(['node-project']);

      const modulesRoot = join(root, 'node_modules');
      await mkdir(join(modulesRoot, 'node-child'), { recursive: true });
      await mkdir(join(modulesRoot, 'node_modules', 'node-deep'), { recursive: true });
      const underModules = await searchBrowseEntries({
        rootPath: modulesRoot,
        query: 'node',
        showHidden: false,
        kind: 'folder',
      });
      // The root itself is searched; a nested `node_modules` is skipped.
      expect(relativeNames(modulesRoot, underModules)).toEqual(['node-child', 'node-inside']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips an unreadable subdirectory without failing or completing early', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-root'));
      await mkdir(join(root, 'blocked', 'hit-blocked'), { recursive: true });
      const blocked = join(root, 'blocked');
      vi.mocked(readdir).mockImplementation(((path: unknown, options: unknown) => {
        if (String(path) === blocked) return Promise.reject(permissionError('EACCES: denied'));
        return (realFs.readdir as (p: unknown, o: unknown) => Promise<unknown>)(path, options);
      }) as never);

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(relativeNames(root, result)).toEqual(['hit-root']);
      expect(expectSearch(result).complete).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports PERMISSION_DENIED for an unreadable root', async () => {
    const root = await createRoot();
    try {
      vi.mocked(readdir).mockRejectedValueOnce(permissionError('EACCES: permission denied'));

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(result).toMatchObject({ kind: 'error', code: 'PERMISSION_DENIED', path: root });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports READ_FAILED for a missing root and never falls back to an ancestor', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-child'));
      const missing = join(root, 'ghost', 'deeper');

      const result = await searchBrowseEntries({
        rootPath: missing,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(result).toMatchObject({ kind: 'error', code: 'READ_FAILED', path: missing });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports READ_FAILED for a non-directory root', async () => {
    const root = await createRoot();
    try {
      const file = join(root, 'hit-file.txt');
      await writeFile(file, 'x');

      const result = await searchBrowseEntries({
        rootPath: file,
        query: 'hit',
        showHidden: false,
        kind: 'file',
      });

      expect(result).toMatchObject({
        kind: 'error',
        code: 'READ_FAILED',
        message: 'Search root is not a directory',
        path: file,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports UNSUPPORTED_PLATFORM on win32', async () => {
    vi.mocked(platform).mockReturnValue('win32');

    const result = await searchBrowseEntries({
      rootPath: '/tmp/anywhere',
      query: 'hit',
      showHidden: false,
      kind: 'folder',
    });

    expect(result).toMatchObject({
      kind: 'error',
      code: 'UNSUPPORTED_PLATFORM',
      path: '/tmp/anywhere',
    });
  });

  it('reports TIMEOUT when the walk hangs past the hard timeout', async () => {
    const root = await createRoot();
    try {
      vi.useFakeTimers();
      vi.mocked(readdir).mockReturnValue(new Promise(() => {}) as never);

      const promise = searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });
      await vi.advanceTimersByTimeAsync(SEARCH_LIMITS.hardTimeoutMs);

      await expect(promise).resolves.toMatchObject({
        kind: 'error',
        code: 'TIMEOUT',
        path: root,
      });
    } finally {
      vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns partial results when the time budget stops the walk', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-root'));
      await mkdir(join(root, 'sub', 'hit-sub'), { recursive: true });
      let calls = 0;
      const now = () => {
        calls += 1;
        return calls <= 2 ? 0 : 1_000;
      };

      const result = await searchBrowseEntries(
        { rootPath: root, query: 'hit', showHidden: false, kind: 'folder' },
        { timeBudgetMs: 500, now }
      );

      expect(relativeNames(root, result)).toEqual(['hit-root']);
      expect(expectSearch(result).complete).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns partial results when the directory bound stops the walk', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-root'));
      await mkdir(join(root, 'sub', 'hit-sub'), { recursive: true });

      const result = await searchBrowseEntries(
        { rootPath: root, query: 'hit', showHidden: false, kind: 'folder' },
        { maxDirectories: 1 }
      );

      expect(relativeNames(root, result)).toEqual(['hit-root']);
      expect(expectSearch(result).complete).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('sets createdAt null when the filesystem reports no birth time', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-dir'));
      const target = join(root, 'hit-dir');
      vi.mocked(lstat).mockImplementation(((path: unknown) => {
        if (String(path) === target) {
          return Promise.resolve({ birthtimeMs: 0, mtimeMs: 1_234.7 } as never);
        }
        return realFs.lstat(path as never);
      }) as never);

      const result = expectSearch(
        await searchBrowseEntries({
          rootPath: root,
          query: 'hit',
          showHidden: false,
          kind: 'folder',
        })
      );

      expect(result.results).toEqual([
        {
          name: 'hit-dir',
          path: target,
          parentPath: root,
          kind: 'folder',
          createdAt: null,
          modifiedAt: 1_234,
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips an entry whose metadata cannot be read', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-ok'));
      await mkdir(join(root, 'hit-broken'));
      const broken = join(root, 'hit-broken');
      vi.mocked(lstat).mockImplementation(((path: unknown) => {
        if (String(path) === broken) return Promise.reject(permissionError('EACCES: denied'));
        return realFs.lstat(path as never);
      }) as never);

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(relativeNames(root, result)).toEqual(['hit-ok']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips entry names the backend would reject', async () => {
    const root = await createRoot();
    try {
      await mkdir(join(root, 'hit-ok'));
      await mkdir(join(root, 'hit\ttab'));

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(relativeNames(root, result)).toEqual(['hit-ok']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('skips a match whose path is over the path cap', async () => {
    const root = await createRoot();
    try {
      const segment = 'a'.repeat(250);
      const entries = new Map<string, ReturnType<typeof fakeDirent>[]>();
      let current = root;
      for (let level = 0; level < 4; level += 1) {
        entries.set(current, [fakeDirent(segment)]);
        current = join(current, segment);
      }
      entries.set(current, [fakeDirent('hit-child')]);
      vi.mocked(readdir).mockImplementation(((path: unknown) =>
        Promise.resolve(entries.get(String(path)) ?? [])) as never);

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(expectSearch(result).results).toEqual([]);
      expect(lstat).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns an error result for an invalid query or root path', async () => {
    const root = await createRoot();
    try {
      expect(
        await searchBrowseEntries({
          rootPath: root,
          query: '   ',
          showHidden: false,
          kind: 'folder',
        })
      ).toMatchObject({ kind: 'error', code: 'READ_FAILED', path: root });

      expect(
        await searchBrowseEntries({
          rootPath: root,
          query: 'x'.repeat(129),
          showHidden: false,
          kind: 'folder',
        })
      ).toMatchObject({ kind: 'error', code: 'READ_FAILED', path: root });

      expect(
        await searchBrowseEntries({
          rootPath: 'relative/path',
          query: 'hit',
          showHidden: false,
          kind: 'folder',
        })
      ).toMatchObject({ kind: 'error', code: 'READ_FAILED', path: 'relative/path' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns a READ_FAILED result when the filesystem throws unexpectedly', async () => {
    const root = await createRoot();
    try {
      vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('I/O error'), { code: 'EIO' }));

      const result = await searchBrowseEntries({
        rootPath: root,
        query: 'hit',
        showHidden: false,
        kind: 'folder',
      });

      expect(result).toMatchObject({ kind: 'error', code: 'READ_FAILED', message: 'I/O error' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
