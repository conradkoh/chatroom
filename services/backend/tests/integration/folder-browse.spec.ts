/**
 * Remote folder browse — Integration Tests
 *
 * Covers the `api.folderBrowse.*` session contract (open, navigate, search, close, get, getListing,
 * getSearchResult, daemonPending, reportListing) and
 * `internal.folderBrowse.cleanupExpiredFolderBrowseSessions`. No machine command is ever enqueued.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { getInboxCommandsForMachine } from '../helpers/machine-command-inbox';

const START = 1_800_000_000_000;
const IDLE_TTL_MS = 10 * 60_000;

async function setupMachine(sessionKey: string, machineId: string) {
  const { sessionId } = await createTestSession(sessionKey);
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, machineId };
}

function listingReport(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'listing' as const,
    path: '/home/e2e',
    parentPath: '/home',
    entries: [{ name: 'projects' }, { name: 'scratch' }],
    dirCount: 2,
    fileCount: 3,
    hiddenCount: 1,
    complete: true,
    ...overrides,
  };
}

function searchEntry(overrides: Record<string, unknown> = {}) {
  return {
    name: 'projects',
    path: '/home/e2e/projects',
    parentPath: '/home/e2e',
    kind: 'folder' as const,
    createdAt: START - 10_000,
    modifiedAt: START - 5_000,
    ...overrides,
  };
}

function searchReport(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'search' as const,
    results: [searchEntry()],
    complete: true,
    truncated: false,
    ...overrides,
  };
}

async function searchSession(
  sessionId: SessionId,
  browseId: Id<'chatroom_folderBrowseSessions'>,
  overrides: Record<string, unknown> = {}
) {
  return t.mutation(api.folderBrowse.search, {
    sessionId,
    browseId,
    query: 'proj',
    rootPath: '/home/e2e',
    showHidden: false,
    kind: 'folder' as const,
    ...overrides,
  });
}

async function openSession(
  sessionId: SessionId,
  machineId: string,
  path?: string
): Promise<Id<'chatroom_folderBrowseSessions'>> {
  const { browseId } = await t.mutation(api.folderBrowse.open, { sessionId, machineId, path });
  return browseId;
}

function countSessionsFor(userId: Id<'users'>, machineId: string): Promise<number> {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_folderBrowseSessions')
          .withIndex('by_user_machine', (q) => q.eq('userId', userId).eq('machineId', machineId))
          .collect()
      ).length
  );
}

function countListingsFor(browseId: Id<'chatroom_folderBrowseSessions'>): Promise<number> {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_folderBrowseListings')
          .withIndex('by_browseId', (q) => q.eq('browseId', browseId))
          .collect()
      ).length
  );
}

function countSearchesFor(browseId: Id<'chatroom_folderBrowseSessions'>): Promise<number> {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_folderBrowseSearches')
          .withIndex('by_browseId', (q) => q.eq('browseId', browseId))
          .collect()
      ).length
  );
}

async function userIdFor(sessionId: string): Promise<Id<'users'>> {
  return t.run(async (ctx) => {
    const session = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .first();
    if (!session?.userId) throw new Error(`No session for ${sessionId}`);
    return session.userId;
  });
}

async function drainScheduler(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

afterEach(() => {
  vi.useRealTimers();
});

describe('folder browse sessions', () => {
  // ── open ──────────────────────────────────────────────────────────────────

  test('open creates a pending session owned by the caller and enqueues no machine command', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-open-owner', 'machine-fb-open');

    const browseId = await openSession(sessionId, machineId);
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(session).toMatchObject({
      machineId,
      state: 'pending',
      navSeq: 1,
      requestedPath: null,
      showHidden: false,
      filter: null,
      pendingSince: START,
      error: null,
      expiresAt: START + IDLE_TTL_MS,
    });
    expect(await getInboxCommandsForMachine(machineId)).toEqual([]);
  });

  test('open normalizes the start path', async () => {
    const { sessionId, machineId } = await setupMachine(
      'fb-open-normalize',
      'machine-fb-normalize'
    );

    const browseId = await openSession(sessionId, machineId, '//tmp///work/');
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(session?.requestedPath).toBe('/tmp/work');
  });

  test('open rejects an invalid path', async () => {
    const { sessionId, machineId } = await setupMachine('fb-open-invalid', 'machine-fb-invalid');

    for (const path of ['tmp', '/tmp/../etc']) {
      await expect(
        t.mutation(api.folderBrowse.open, { sessionId, machineId, path })
      ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_PATH' } });
    }
  });

  test('open requires ownership', async () => {
    const { machineId } = await setupMachine('fb-owner-a', 'machine-fb-owner-a');
    const { sessionId: otherSessionId } = await createTestSession('fb-other-user');

    await expect(
      t.mutation(api.folderBrowse.open, { sessionId: otherSessionId, machineId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });

    const { sessionId } = await createTestSession('fb-owner-unregistered');
    await expect(
      t.mutation(api.folderBrowse.open, { sessionId, machineId: 'machine-never-registered' })
    ).rejects.toMatchObject({ data: { code: 'MACHINE_NOT_FOUND' } });
  });

  test('open evicts the oldest session beyond three per user and machine', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-evict-owner', 'machine-fb-evict');
    const userId = await userIdFor(sessionId);

    const browseA = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId: browseA,
      navSeq: 1,
      result: listingReport(),
    });
    await searchSession(sessionId, browseA);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId: browseA,
      navSeq: 2,
      result: searchReport(),
    });
    expect(await countSearchesFor(browseA)).toBe(1);
    vi.setSystemTime(START + 1_000);
    await openSession(sessionId, machineId);
    vi.setSystemTime(START + 2_000);
    await openSession(sessionId, machineId);
    vi.setSystemTime(START + 3_000);
    const browseD = await openSession(sessionId, machineId);

    expect(await t.query(api.folderBrowse.get, { sessionId, browseId: browseA })).toBeNull();
    expect(await countListingsFor(browseA)).toBe(0);
    expect(await countSearchesFor(browseA)).toBe(0);
    expect(await countSessionsFor(userId, machineId)).toBe(3);
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId: browseD })).not.toBeNull();
  });

  // ── navigate ──────────────────────────────────────────────────────────────

  test('navigate advances navSeq in place and refreshes the pending request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-nav-owner', 'machine-fb-nav');
    const userId = await userIdFor(sessionId);
    const browseId = await openSession(sessionId, machineId);

    const later = START + 5_000;
    vi.setSystemTime(later);
    const result = await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '/home/e2e',
      showHidden: false,
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(result).toEqual({ navSeq: 2 });
    expect(session).toMatchObject({
      state: 'pending',
      navSeq: 2,
      requestedPath: '/home/e2e',
      pendingSince: later,
      expiresAt: later + IDLE_TTL_MS,
    });
    expect(await countSessionsFor(userId, machineId)).toBe(1);
  });

  test('an identical pending navigation is a no-op', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-nav-noop', 'machine-fb-noop');
    const browseId = await openSession(sessionId, machineId, '/tmp');
    const before = await t.query(api.folderBrowse.get, { sessionId, browseId });

    vi.setSystemTime(START + 5_000);
    const first = await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '//tmp/',
      showHidden: false,
    });
    const second = await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '//tmp/',
      showHidden: false,
    });
    const after = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(first).toEqual({ navSeq: 1 });
    expect(second).toEqual({ navSeq: 1 });
    expect(after?.pendingSince).toBe(before?.pendingSince);
    expect(after?.expiresAt).toBe(before?.expiresAt);
  });

  test('navigate rejects an expired session', async () => {
    const { sessionId, machineId } = await setupMachine('fb-nav-expired', 'machine-fb-expired');
    const browseId = await openSession(sessionId, machineId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_folderBrowseSessions', browseId, { expiresAt: Date.now() - 1 });
    });

    await expect(
      t.mutation(api.folderBrowse.navigate, {
        sessionId,
        browseId,
        path: '/tmp',
        showHidden: false,
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_EXPIRED' } });
  });

  test("navigate rejects another user's session", async () => {
    const { sessionId, machineId } = await setupMachine('fb-nav-owner-x', 'machine-fb-nav-x');
    const browseId = await openSession(sessionId, machineId);
    const { sessionId: otherSessionId } = await createTestSession('fb-nav-other');

    await expect(
      t.mutation(api.folderBrowse.navigate, {
        sessionId: otherSessionId,
        browseId,
        path: '/tmp',
        showHidden: false,
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_NOT_FOUND' } });
  });

  test('navigate validates the path and the filter', async () => {
    const { sessionId, machineId } = await setupMachine('fb-nav-validate', 'machine-fb-validate');
    const browseId = await openSession(sessionId, machineId);

    await expect(
      t.mutation(api.folderBrowse.navigate, { sessionId, browseId, path: '/..', showHidden: false })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_PATH' } });

    await expect(
      t.mutation(api.folderBrowse.navigate, {
        sessionId,
        browseId,
        path: '/tmp/a\tb',
        showHidden: false,
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_PATH' } });

    await expect(
      t.mutation(api.folderBrowse.navigate, {
        sessionId,
        browseId,
        path: '/tmp',
        showHidden: false,
        filter: 'x'.repeat(129),
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_PATH' } });

    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: null,
      showHidden: false,
      filter: '   ',
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    expect(session?.filter).toBeNull();
  });

  // ── reportListing ─────────────────────────────────────────────────────────

  test('reportListing applies a matching listing and marks the session ready', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-report-ok', 'machine-fb-report');
    const browseId = await openSession(sessionId, machineId);

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const listing = await t.query(api.folderBrowse.getListing, { sessionId, browseId });

    expect(outcome).toEqual({ outcome: 'applied' });
    expect(session).toMatchObject({ state: 'ready', pendingSince: null, error: null });
    expect(listing).toEqual({
      seq: 1,
      requestedPath: null,
      path: '/home/e2e',
      parentPath: '/home',
      entries: [{ name: 'projects' }, { name: 'scratch' }],
      dirCount: 2,
      fileCount: 3,
      hiddenCount: 1,
      truncated: false,
      complete: true,
      selectable: true,
      listedAt: START,
    });
  });

  test('reportListing returns stale for an older navSeq and writes nothing', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-stale', 'machine-fb-stale');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '/home/e2e',
      showHidden: false,
    });

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(outcome).toEqual({ outcome: 'stale' });
    expect(session).toMatchObject({ state: 'pending', navSeq: 2 });
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).toBeNull();
  });

  test('reportListing returns duplicate once the session is ready', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-dup', 'machine-fb-dup');
    const browseId = await openSession(sessionId, machineId);
    const report = { sessionId, machineId, browseId, navSeq: 1, result: listingReport() };

    expect(await t.mutation(api.folderBrowse.reportListing, report)).toEqual({
      outcome: 'applied',
    });
    const firstListedAt = (await t.query(api.folderBrowse.getListing, { sessionId, browseId }))
      ?.listedAt;

    expect(await t.mutation(api.folderBrowse.reportListing, report)).toEqual({
      outcome: 'duplicate',
    });
    const listing = await t.query(api.folderBrowse.getListing, { sessionId, browseId });
    expect(listing?.listedAt).toBe(firstListedAt);
  });

  test('reportListing returns expired past the idle TTL', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-expired', 'machine-fb-exp');
    const browseId = await openSession(sessionId, machineId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_folderBrowseSessions', browseId, { expiresAt: Date.now() - 1 });
    });

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });

    expect(outcome).toEqual({ outcome: 'expired' });
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).toBeNull();
  });

  test('reportListing returns not_found for a deleted session', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-gone', 'machine-fb-gone');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.close, { sessionId, browseId });

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });

    expect(outcome).toEqual({ outcome: 'not_found' });
  });

  test('reportListing rejects a machine mismatch and leaves the session pending', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-mismatch', 'machine-fb-mis-a');
    await registerMachineWithDaemon(sessionId, 'machine-fb-mis-b');
    const browseId = await openSession(sessionId, machineId);

    await expect(
      t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId: 'machine-fb-mis-b',
        browseId,
        navSeq: 1,
        result: listingReport(),
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });

    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    expect(session?.state).toBe('pending');
  });

  test('reportListing enforces the listing contract', async () => {
    const { sessionId, machineId } = await setupMachine(
      'fb-report-contract',
      'machine-fb-contract'
    );
    const browseId = await openSession(sessionId, machineId);

    const invalid: Record<string, unknown>[] = [
      // 501 entries
      {
        entries: Array.from({ length: 501 }, (_, i) => ({ name: `d${i}` })),
        dirCount: 501,
      },
      // name containing a slash
      { entries: [{ name: 'a/b' }], dirCount: 1 },
      // name containing a tab, ESC, or DEL
      { entries: [{ name: 'a\tb' }], dirCount: 1 },
      { entries: [{ name: 'a\x1bb' }], dirCount: 1 },
      { entries: [{ name: 'a\x7fb' }], dirCount: 1 },
      // empty name
      { entries: [{ name: '' }], dirCount: 1 },
      // 256-character name
      { entries: [{ name: 'n'.repeat(256) }], dirCount: 1 },
      // 300 × 250 bytes = 75,000 name bytes, over the 65,536 cap
      {
        entries: Array.from({ length: 300 }, (_, i) => ({
          name: `${i}`.padEnd(250, 'x'),
        })),
        dirCount: 300,
      },
      // more entries than dirCount
      { entries: [{ name: 'a' }, { name: 'b' }], dirCount: 1 },
      // non-integer count
      { dirCount: 1.5 },
      // path not normalized
      { path: '/home//e2e' },
      // parentPath does not match the path
      { parentPath: '/wrong' },
      // root must have a null parent
      { path: '/', parentPath: '/' },
    ];

    for (const overrides of invalid) {
      await expect(
        t.mutation(api.folderBrowse.reportListing, {
          sessionId,
          machineId,
          browseId,
          navSeq: 1,
          result: listingReport(overrides),
        })
      ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_LISTING' } });

      const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
      expect(session?.state).toBe('pending');
    }
  });

  test('reportListing computes selectable from the working-dir rule', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-select', 'machine-fb-select');

    const cases = [
      { path: '/home/e2e', parentPath: '/home', selectable: true },
      { path: '/', parentPath: null, selectable: false },
      { path: '/home/My (old) #2', parentPath: '/home', selectable: false },
    ];
    for (const c of cases) {
      const browseId = await openSession(sessionId, machineId);
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 1,
        result: listingReport({ path: c.path, parentPath: c.parentPath }),
      });
      const listing = await t.query(api.folderBrowse.getListing, { sessionId, browseId });
      expect(listing?.selectable).toBe(c.selectable);
    }

    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport({ dirCount: 3 }),
    });
    const truncated = await t.query(api.folderBrowse.getListing, { sessionId, browseId });
    expect(truncated?.truncated).toBe(true);
  });

  test('reportListing applies an error and keeps the previous listing', async () => {
    const { sessionId, machineId } = await setupMachine('fb-report-error', 'machine-fb-error');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const previous = await t.query(api.folderBrowse.getListing, { sessionId, browseId });
    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '/root',
      showHidden: false,
    });

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 2,
      result: { kind: 'error', code: 'PERMISSION_DENIED', message: 'denied', path: '/root' },
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const listing = await t.query(api.folderBrowse.getListing, { sessionId, browseId });

    expect(outcome).toEqual({ outcome: 'applied' });
    expect(session).toMatchObject({
      state: 'error',
      pendingSince: null,
      error: { code: 'PERMISSION_DENIED', message: 'denied', path: '/root' },
    });
    expect(listing).toEqual(previous);

    // A long error message is capped at 500 characters.
    const second = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId: second,
      navSeq: 1,
      result: { kind: 'error', code: 'READ_FAILED', message: 'm'.repeat(600), path: '/x' },
    });
    const capped = await t.query(api.folderBrowse.get, { sessionId, browseId: second });
    expect(capped?.error?.message.length).toBe(500);
  });

  // ── get / getListing ──────────────────────────────────────────────────────

  test('get returns null for another user and for an unknown session', async () => {
    const { sessionId, machineId } = await setupMachine('fb-get-owner', 'machine-fb-get');
    const browseId = await openSession(sessionId, machineId);
    const { sessionId: otherSessionId } = await createTestSession('fb-get-other');

    expect(await t.query(api.folderBrowse.get, { sessionId: otherSessionId, browseId })).toBeNull();
    expect(
      await t.query(api.folderBrowse.get, { sessionId: 'no-such-session' as never, browseId })
    ).toBeNull();

    await t.mutation(api.folderBrowse.close, { sessionId, browseId });
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toBeNull();
  });

  test('getListing is not invalidated by navigate', async () => {
    const { sessionId, machineId } = await setupMachine('fb-getl-nav', 'machine-fb-getl');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const before = await t.query(api.folderBrowse.getListing, { sessionId, browseId });

    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '/home/e2e/projects',
      showHidden: false,
    });
    const after = await t.query(api.folderBrowse.getListing, { sessionId, browseId });

    expect(after).toEqual(before);
    expect(after?.seq).toBe(1);
  });

  test('getListing returns null for another user and when there is no session', async () => {
    const { sessionId, machineId } = await setupMachine('fb-getl-owner', 'machine-fb-getl-o');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const { sessionId: otherSessionId } = await createTestSession('fb-getl-other');

    expect(
      await t.query(api.folderBrowse.getListing, { sessionId: otherSessionId, browseId })
    ).toBeNull();
    expect(
      await t.query(api.folderBrowse.getListing, {
        sessionId: 'no-such-session' as never,
        browseId,
      })
    ).toBeNull();
  });

  // ── close ─────────────────────────────────────────────────────────────────

  test('close deletes the session and its listing and is idempotent', async () => {
    const { sessionId, machineId } = await setupMachine('fb-close-owner', 'machine-fb-close');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });

    expect(await t.mutation(api.folderBrowse.close, { sessionId, browseId })).toEqual({
      closed: true,
    });
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toBeNull();
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).toBeNull();
    expect(await countListingsFor(browseId)).toBe(0);
    expect(await t.mutation(api.folderBrowse.close, { sessionId, browseId })).toEqual({
      closed: false,
    });
  });

  test("close does not delete another user's session", async () => {
    const { sessionId, machineId } = await setupMachine('fb-close-guard', 'machine-fb-guard');
    const browseId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    const { sessionId: otherSessionId } = await createTestSession('fb-close-other');

    expect(
      await t.mutation(api.folderBrowse.close, { sessionId: otherSessionId, browseId })
    ).toEqual({ closed: false });
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).not.toBeNull();
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).not.toBeNull();
  });

  // ── daemonPending ─────────────────────────────────────────────────────────

  test('daemonPending returns the pending navigation for the owning daemon only', async () => {
    const { sessionId, machineId } = await setupMachine('fb-pending-owner', 'machine-fb-pending');
    const browseId = await openSession(sessionId, machineId);

    expect(await t.query(api.folderBrowse.daemonPending, { sessionId, machineId })).toEqual([
      {
        browseId,
        navSeq: 1,
        request: 'listing',
        path: null,
        showHidden: false,
        filter: null,
        query: null,
        kind: null,
      },
    ]);

    const { sessionId: otherSessionId } = await createTestSession('fb-pending-other');
    expect(
      await t.query(api.folderBrowse.daemonPending, {
        sessionId: otherSessionId,
        machineId,
      })
    ).toEqual([]);
    expect(
      await t.query(api.folderBrowse.daemonPending, {
        sessionId: 'no-such-session' as never,
        machineId,
      })
    ).toEqual([]);
    expect(
      await t.query(api.folderBrowse.daemonPending, {
        sessionId,
        machineId: 'machine-fb-does-not-exist',
      })
    ).toEqual([]);

    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    expect(await t.query(api.folderBrowse.daemonPending, { sessionId, machineId })).toEqual([]);

    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: null,
      showHidden: false,
      filter: 'proj',
    });
    const pending = await t.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    expect(pending).toEqual([
      {
        browseId,
        navSeq: 2,
        request: 'listing',
        path: null,
        showHidden: false,
        filter: 'proj',
        query: null,
        kind: null,
      },
    ]);
  });

  test('daemonPending only returns pending sessions', async () => {
    const { sessionId, machineId } = await setupMachine('fb-pending-two', 'machine-fb-two');
    const first = await openSession(sessionId, machineId);
    const second = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId: first,
      navSeq: 1,
      result: listingReport(),
    });

    const pending = await t.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    expect(pending.map((row) => row.browseId)).toEqual([second]);
  });

  test('daemonPending and reportListing ignore rows owned by another user', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId: ownerSession, machineId } = await setupMachine(
      'fb-pending-b-owner',
      'machine-fb-pending-b'
    );
    const { sessionId: foreignSession } = await createTestSession('fb-pending-b-foreign');
    const foreignUserId = await userIdFor(foreignSession);

    // A session owned by A, sitting on a machine owned by B.
    const foreignBrowseId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_folderBrowseSessions', {
        userId: foreignUserId,
        machineId,
        state: 'pending',
        navSeq: 1,
        requestedPath: '/a-secret',
        showHidden: false,
        createdAt: START,
        expiresAt: START + IDLE_TTL_MS,
      })
    );

    // An expired session owned by B, plus one live session owned by B.
    const expiredId = await openSession(ownerSession, machineId, '/expired');
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_folderBrowseSessions', expiredId, { expiresAt: START - 1 });
    });
    const liveId = await openSession(ownerSession, machineId, '/live');

    expect(
      await t.query(api.folderBrowse.daemonPending, { sessionId: ownerSession, machineId })
    ).toEqual([
      {
        browseId: liveId,
        navSeq: 1,
        request: 'listing',
        path: '/live',
        showHidden: false,
        filter: null,
        query: null,
        kind: null,
      },
    ]);

    // B may not apply a listing for A's row, and nothing is written.
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId: ownerSession,
        machineId,
        browseId: foreignBrowseId,
        navSeq: 1,
        result: listingReport(),
      })
    ).toEqual({ outcome: 'not_found' });

    const foreignRow = await t.run(async (ctx) =>
      ctx.db.get('chatroom_folderBrowseSessions', foreignBrowseId)
    );
    expect(foreignRow?.state).toBe('pending');
    expect(await countListingsFor(foreignBrowseId)).toBe(0);

    // A does not own the machine, so A sees nothing even though A owns the row.
    expect(
      await t.query(api.folderBrowse.daemonPending, { sessionId: foreignSession, machineId })
    ).toEqual([]);
  });

  // ── end-to-end ────────────────────────────────────────────────────────────

  test('end-to-end: open, daemonPending, reportListing, then get and getListing', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-e2e-owner', 'machine-fb-e2e');

    const browseId = await openSession(sessionId, machineId);
    expect(await getInboxCommandsForMachine(machineId)).toEqual([]);

    const pendingBefore = await t.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    expect(pendingBefore).toHaveLength(1);
    expect(pendingBefore[0]).toMatchObject({ path: null, navSeq: 1 });

    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });
    expect(outcome).toEqual({ outcome: 'applied' });

    const ready = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const listed = await t.query(api.folderBrowse.getListing, { sessionId, browseId });
    expect(ready?.state).toBe('ready');
    expect(listed?.path).toBe('/home/e2e');
    expect(listed?.entries[0].name).toBe('projects');

    expect(
      await t.mutation(api.folderBrowse.navigate, {
        sessionId,
        browseId,
        path: '/home/e2e/projects',
        showHidden: false,
      })
    ).toEqual({ navSeq: 2 });

    const pendingAfter = await t.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    expect(pendingAfter).toHaveLength(1);
    expect(pendingAfter[0]).toMatchObject({ path: '/home/e2e/projects', navSeq: 2 });

    // The listing content is unchanged while the new navigation is pending.
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).toEqual(listed);
  });
  // ── cleanup ───────────────────────────────────────────────────────────────

  test('cleanup deletes expired sessions and their listings and keeps live ones', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-cleanup-owner', 'machine-fb-cleanup');
    const userId = await userIdFor(sessionId);

    const expiredId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('chatroom_folderBrowseSessions', {
        userId,
        machineId,
        state: 'ready',
        navSeq: 1,
        requestedPath: '/old',
        showHidden: false,
        createdAt: START - 60_000,
        expiresAt: START - 1,
      });
      await ctx.db.insert('chatroom_folderBrowseListings', {
        browseId: id,
        userId,
        machineId,
        seq: 1,
        requestedPath: '/old',
        path: '/old',
        parentPath: '/',
        entries: [],
        dirCount: 0,
        fileCount: 0,
        hiddenCount: 0,
        truncated: false,
        complete: true,
        selectable: true,
        listedAt: START - 60_000,
      });
      await ctx.db.insert('chatroom_folderBrowseSearches', {
        browseId: id,
        userId,
        machineId,
        seq: 1,
        query: 'old',
        rootPath: '/old',
        kind: 'folder',
        requestedAt: START - 60_000,
        complete: true,
        truncated: false,
        results: [],
      });
      return id;
    });
    const liveId = await openSession(sessionId, machineId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId: liveId,
      navSeq: 1,
      result: listingReport(),
    });

    await t.mutation(internal.folderBrowse.cleanupExpiredFolderBrowseSessions, {});

    expect(await countSessionsFor(userId, machineId)).toBe(1);
    expect(await countListingsFor(expiredId)).toBe(0);
    expect(await countListingsFor(liveId)).toBe(1);
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId: liveId })).not.toBeNull();
  });

  test('cleanup reschedules on a full batch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-cleanup-batch', 'machine-fb-batch');
    const userId = await userIdFor(sessionId);

    const withListing: Id<'chatroom_folderBrowseSessions'>[] = await t.run(async (ctx) => {
      const ids: Id<'chatroom_folderBrowseSessions'>[] = [];
      for (let i = 0; i < 101; i++) {
        const id = await ctx.db.insert('chatroom_folderBrowseSessions', {
          userId,
          machineId,
          state: 'pending',
          navSeq: 1,
          requestedPath: null,
          showHidden: false,
          createdAt: START - 60_000,
          expiresAt: START - 1,
        });
        ids.push(id);
        if (i < 3) {
          await ctx.db.insert('chatroom_folderBrowseListings', {
            browseId: id,
            userId,
            machineId,
            seq: 1,
            requestedPath: null,
            path: '/',
            parentPath: null,
            entries: [],
            dirCount: 0,
            fileCount: 0,
            hiddenCount: 0,
            truncated: false,
            complete: true,
            selectable: false,
            listedAt: START - 60_000,
          });
          await ctx.db.insert('chatroom_folderBrowseSearches', {
            browseId: id,
            userId,
            machineId,
            seq: 1,
            query: 'x',
            rootPath: '/',
            kind: 'folder',
            requestedAt: START - 60_000,
            complete: true,
            truncated: false,
            results: [],
          });
        }
      }
      return ids.slice(0, 3);
    });

    await t.mutation(internal.folderBrowse.cleanupExpiredFolderBrowseSessions, {});
    expect(await countSessionsFor(userId, machineId)).toBe(1);

    await drainScheduler();
    expect(await countSessionsFor(userId, machineId)).toBe(0);
    for (const browseId of withListing) {
      expect(await countListingsFor(browseId)).toBe(0);
      expect(await countSearchesFor(browseId)).toBe(0);
    }
  });
});

describe('folder browse search', () => {
  // ── search ────────────────────────────────────────────────────────────────

  test('search stores the pending request, bumps navSeq, and refreshes the TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-search-store', 'machine-fb-search');
    const browseId = await openSession(sessionId, machineId, '/home/e2e');
    await t.mutation(api.folderBrowse.navigate, {
      sessionId,
      browseId,
      path: '/home/e2e',
      showHidden: false,
      filter: 'proj',
    });

    const later = START + 5_000;
    vi.setSystemTime(later);
    const result = await searchSession(sessionId, browseId, {
      query: '  proj  ',
      rootPath: '//home/e2e/',
      showHidden: true,
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const row = await t.run(async (ctx) => ctx.db.get('chatroom_folderBrowseSessions', browseId));

    expect(result).toEqual({ navSeq: 3 });
    expect(row?.search).toEqual({ query: 'proj', rootPath: '/home/e2e', kind: 'folder' });
    expect(session).toMatchObject({
      state: 'pending',
      navSeq: 3,
      request: 'search',
      requestedPath: '/home/e2e',
      filter: 'proj',
      showHidden: true,
      pendingSince: later,
      error: null,
      expiresAt: later + IDLE_TTL_MS,
    });
  });

  test('an identical pending search is a no-op', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-search-noop', 'machine-fb-search-noop');
    const browseId = await openSession(sessionId, machineId);

    const first = await searchSession(sessionId, browseId);
    const before = await t.query(api.folderBrowse.get, { sessionId, browseId });
    vi.setSystemTime(START + 5_000);
    const second = await searchSession(sessionId, browseId, {
      query: '  proj  ',
      rootPath: '//home/e2e/',
    });
    const unchanged = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const third = await searchSession(sessionId, browseId, { showHidden: true });
    const after = await t.query(api.folderBrowse.get, { sessionId, browseId });

    expect(first).toEqual({ navSeq: 2 });
    expect(second).toEqual({ navSeq: 2 });
    expect(unchanged?.pendingSince).toBe(before?.pendingSince);
    expect(unchanged?.expiresAt).toBe(before?.expiresAt);
    expect(third).toEqual({ navSeq: 3 });
    expect(after?.pendingSince).toBe(START + 5_000);
  });

  test('search rejects an expired session and another user', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-owner', 'machine-fb-search-own');
    const browseId = await openSession(sessionId, machineId);
    const { sessionId: otherSessionId } = await createTestSession('fb-search-other');

    await expect(searchSession(otherSessionId, browseId)).rejects.toMatchObject({
      data: { code: 'FOLDER_BROWSE_NOT_FOUND' },
    });
    await expect(
      t.mutation(api.folderBrowse.search, {
        sessionId: 'no-such-session' as never,
        browseId,
        query: 'proj',
        rootPath: '/home/e2e',
        showHidden: false,
        kind: 'folder',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });

    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_folderBrowseSessions', browseId, { expiresAt: Date.now() - 1 });
    });
    await expect(searchSession(sessionId, browseId)).rejects.toMatchObject({
      data: { code: 'FOLDER_BROWSE_EXPIRED' },
    });
  });

  test('search validates the query and the root path', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-valid', 'machine-fb-search-val');
    const browseId = await openSession(sessionId, machineId);

    for (const query of ['', '   ', 'x'.repeat(129)]) {
      await expect(searchSession(sessionId, browseId, { query })).rejects.toMatchObject({
        data: { code: 'FOLDER_BROWSE_INVALID_PATH' },
      });
    }
    for (const rootPath of ['relative', '/a/../b', '/a\tb', `/${'x'.repeat(1024)}`]) {
      await expect(searchSession(sessionId, browseId, { rootPath })).rejects.toMatchObject({
        data: { code: 'FOLDER_BROWSE_INVALID_PATH' },
      });
    }

    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
      state: 'pending',
      navSeq: 1,
    });

    // The query cap is inclusive: 128 characters is accepted.
    expect(await searchSession(sessionId, browseId, { query: 'x'.repeat(128) })).toEqual({
      navSeq: 2,
    });
  });

  test('search requires a known kind', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-kind', 'machine-fb-search-kind');
    const browseId = await openSession(sessionId, machineId);

    await expect(searchSession(sessionId, browseId, { kind: 'thing' })).rejects.toThrow(
      /Validator error/
    );
    await expect(
      t.mutation(api.folderBrowse.search, {
        sessionId,
        browseId,
        query: 'proj',
        rootPath: '/home/e2e',
        showHidden: false,
      } as never)
    ).rejects.toThrow(/Validator error/);
  });

  test('daemonPending carries the search request and get reports request search', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-pend', 'machine-fb-search-pend');
    const browseId = await openSession(sessionId, machineId);

    await searchSession(sessionId, browseId, { query: '  proj  ', showHidden: true });

    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
      request: 'search',
      state: 'pending',
      navSeq: 2,
    });
    expect(await t.query(api.folderBrowse.daemonPending, { sessionId, machineId })).toEqual([
      {
        browseId,
        navSeq: 2,
        request: 'search',
        path: '/home/e2e',
        showHidden: true,
        filter: null,
        query: 'proj',
        kind: 'folder',
      },
    ]);
  });

  test('search and navigate supersede each other and the superseded report is stale', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-super', 'machine-fb-search-sup');
    const browseId = await openSession(sessionId, machineId);

    expect(await searchSession(sessionId, browseId)).toEqual({ navSeq: 2 });
    expect(await searchSession(sessionId, browseId, { query: 'other' })).toEqual({ navSeq: 3 });
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport(),
      })
    ).toEqual({ outcome: 'stale' });

    // navigate clears the pending search.
    expect(
      await t.mutation(api.folderBrowse.navigate, {
        sessionId,
        browseId,
        path: '/home/e2e',
        showHidden: false,
      })
    ).toEqual({ navSeq: 4 });
    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
      request: 'listing',
      navSeq: 4,
    });
    expect(await t.query(api.folderBrowse.daemonPending, { sessionId, machineId })).toEqual([
      {
        browseId,
        navSeq: 4,
        request: 'listing',
        path: '/home/e2e',
        showHidden: false,
        filter: null,
        query: null,
        kind: null,
      },
    ]);

    // A late search report is stale, and the listing report applies.
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 3,
        result: searchReport(),
      })
    ).toEqual({ outcome: 'stale' });
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 4,
        result: listingReport(),
      })
    ).toEqual({ outcome: 'applied' });
  });

  test('a listing report for a pending search is rejected and the session stays pending', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-mis', 'machine-fb-search-mis');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId);

    await expect(
      t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: listingReport(),
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_LISTING' } });

    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
      state: 'pending',
      navSeq: 2,
    });
    expect(await countListingsFor(browseId)).toBe(0);

    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport(),
      })
    ).toEqual({ outcome: 'applied' });
  });

  test('a search report for a pending listing is rejected and writes nothing', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-nolist', 'machine-fb-search-nl');
    const browseId = await openSession(sessionId, machineId);

    await expect(
      t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 1,
        result: searchReport(),
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_LISTING' } });

    expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
      state: 'pending',
      navSeq: 1,
    });
    expect(await countSearchesFor(browseId)).toBe(0);
  });

  // ── reportListing / getSearchResult ───────────────────────────────────────

  test('reportListing applies a search report with the pending request parameters', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-search-apply', 'machine-fb-search-app');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId, { query: '  proj  ', rootPath: '//home/e2e/' });

    const later = START + 9_000;
    vi.setSystemTime(later);
    const results = [
      searchEntry({ name: 'proj', path: '/home/e2e/proj', parentPath: '/home/e2e' }),
      searchEntry({
        name: 'proj-old',
        path: '/home/e2e/sub/proj-old',
        parentPath: '/home/e2e/sub',
        createdAt: null,
      }),
    ];
    const report = {
      sessionId,
      machineId,
      browseId,
      navSeq: 2,
      result: searchReport({ results, complete: false, truncated: true }),
    };
    const outcome = await t.mutation(api.folderBrowse.reportListing, report);
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const stored = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    expect(outcome).toEqual({ outcome: 'applied' });
    expect(session).toMatchObject({
      state: 'ready',
      request: 'search',
      pendingSince: null,
      error: null,
    });
    expect(stored).toEqual({
      seq: 2,
      query: 'proj',
      rootPath: '/home/e2e',
      kind: 'folder',
      requestedAt: later,
      complete: false,
      truncated: true,
      results,
    });

    // A duplicate report changes nothing.
    expect(await t.mutation(api.folderBrowse.reportListing, report)).toEqual({
      outcome: 'duplicate',
    });
    expect(await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId })).toEqual(
      stored
    );
  });

  test('a new search keeps the previous result until the next report replaces it', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-keep', 'machine-fb-search-keep');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 2,
      result: searchReport(),
    });
    const before = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    await searchSession(sessionId, browseId, { query: 'scratch' });
    expect(await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId })).toEqual(
      before
    );

    const next = [
      searchEntry({ name: 'scratch', path: '/home/e2e/scratch', parentPath: '/home/e2e' }),
    ];
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 3,
      result: searchReport({ results: next }),
    });
    const after = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    expect(after?.seq).toBe(3);
    expect(after?.query).toBe('scratch');
    expect(after?.results).toEqual(next);
    expect(await countSearchesFor(browseId)).toBe(1);
  });

  test('getSearchResult is null before a search, for another user, and after close', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-get', 'machine-fb-search-get');
    const browseId = await openSession(sessionId, machineId);
    const { sessionId: otherSessionId } = await createTestSession('fb-search-get-other');

    expect(await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId })).toBeNull();

    await searchSession(sessionId, browseId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 2,
      result: searchReport(),
    });
    expect(
      await t.query(api.folderBrowse.getSearchResult, { sessionId: otherSessionId, browseId })
    ).toBeNull();
    expect(
      await t.query(api.folderBrowse.getSearchResult, {
        sessionId: 'no-such-session' as never,
        browseId,
      })
    ).toBeNull();
    expect(await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId })).not.toBeNull();

    await t.mutation(api.folderBrowse.close, { sessionId, browseId });
    expect(await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId })).toBeNull();
    expect(await countSearchesFor(browseId)).toBe(0);
  });

  test('reportListing enforces the search contract', async () => {
    const { sessionId, machineId } = await setupMachine(
      'fb-search-contract',
      'machine-fb-search-con'
    );
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId);

    const invalid: Record<string, unknown>[] = [
      // More than 10 results.
      {
        results: Array.from({ length: 11 }, (_, i) =>
          searchEntry({ name: `d${i}`, path: `/home/e2e/d${i}`, parentPath: '/home/e2e' })
        ),
      },
      // Entry name empty, over-long, with a slash, or with a control character.
      { results: [searchEntry({ name: '' })] },
      { results: [searchEntry({ name: 'n'.repeat(256) })] },
      { results: [searchEntry({ name: 'a/b' })] },
      { results: [searchEntry({ name: 'a\tb' })] },
      // Entry kind differs from the pending kind.
      { results: [searchEntry({ kind: 'file' })] },
      // Path not normalized.
      { results: [searchEntry({ path: '/home/e2e//projects' })] },
      // Path outside the search root, or equal to it.
      {
        results: [searchEntry({ path: '/home/e2e-other/projects', parentPath: '/home/e2e-other' })],
      },
      { results: [searchEntry({ path: '/home/e2e', parentPath: '/home' })] },
      { results: [searchEntry({ path: '/projects', parentPath: '/' })] },
      // parentPath differs from the path's dirname.
      { results: [searchEntry({ parentPath: '/wrong' })] },
      // Negative or non-integer modifiedAt.
      { results: [searchEntry({ modifiedAt: -1 })] },
      { results: [searchEntry({ modifiedAt: 1.5 })] },
      // Non-null negative or non-integer createdAt.
      { results: [searchEntry({ createdAt: -1 })] },
      { results: [searchEntry({ createdAt: 1.5 })] },
    ];

    for (const overrides of invalid) {
      await expect(
        t.mutation(api.folderBrowse.reportListing, {
          sessionId,
          machineId,
          browseId,
          navSeq: 2,
          result: searchReport(overrides),
        })
      ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_LISTING' } });

      expect(await t.query(api.folderBrowse.get, { sessionId, browseId })).toMatchObject({
        state: 'pending',
        navSeq: 2,
      });
      expect(await countSearchesFor(browseId)).toBe(0);
    }

    // Boundary values are accepted: 10 results, a null createdAt, and a top-level path.
    const results = Array.from({ length: 10 }, (_, i) =>
      searchEntry({ name: `d${i}`, path: `/home/e2e/d${i}`, parentPath: '/home/e2e' })
    );
    results[0] = searchEntry({ createdAt: null });
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport({ results }),
      })
    ).toEqual({ outcome: 'applied' });
  });

  test('a search under the filesystem root accepts a top-level entry', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-root', 'machine-fb-search-root');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId, { rootPath: '/' });

    const results = [searchEntry({ name: 'projects', path: '/projects', parentPath: '/' })];
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport({ results }),
      })
    ).toEqual({ outcome: 'applied' });
    expect(
      (await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId }))?.rootPath
    ).toBe('/');
  });

  test('a file search accepts file entries and rejects folder entries', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-file', 'machine-fb-search-file');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId, { kind: 'file' });

    await expect(
      t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport(),
      })
    ).rejects.toMatchObject({ data: { code: 'FOLDER_BROWSE_INVALID_LISTING' } });

    const results = [
      searchEntry({
        name: 'notes.md',
        path: '/home/e2e/notes.md',
        parentPath: '/home/e2e',
        kind: 'file',
        createdAt: null,
      }),
    ];
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport({ results }),
      })
    ).toEqual({ outcome: 'applied' });
    const stored = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });
    expect(stored?.kind).toBe('file');
    expect(stored?.results).toEqual(results);
  });

  test('an error report applies to a pending search and keeps the previous result', async () => {
    const { sessionId, machineId } = await setupMachine('fb-search-err', 'machine-fb-search-err');
    const browseId = await openSession(sessionId, machineId);
    await searchSession(sessionId, browseId);
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 2,
      result: searchReport(),
    });
    const previous = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    await searchSession(sessionId, browseId, { query: 'scratch' });
    const outcome = await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 3,
      result: { kind: 'error', code: 'TIMEOUT', message: 'm'.repeat(600), path: '/home/e2e' },
    });
    const session = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const stored = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    expect(outcome).toEqual({ outcome: 'applied' });
    expect(session).toMatchObject({
      state: 'error',
      request: 'search',
      pendingSince: null,
      error: { code: 'TIMEOUT', message: 'm'.repeat(500), path: '/home/e2e' },
    });
    expect(stored).toEqual(previous);
  });

  // ── end-to-end ────────────────────────────────────────────────────────────

  test('end-to-end: search, daemonPending, search report, then get and getSearchResult', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const { sessionId, machineId } = await setupMachine('fb-search-e2e', 'machine-fb-search-e2e');
    const browseId = await openSession(sessionId, machineId, '/home/e2e');
    await t.mutation(api.folderBrowse.reportListing, {
      sessionId,
      machineId,
      browseId,
      navSeq: 1,
      result: listingReport(),
    });

    expect(await searchSession(sessionId, browseId, { query: 'proj' })).toEqual({ navSeq: 2 });
    expect(await getInboxCommandsForMachine(machineId)).toEqual([]);

    expect(await t.query(api.folderBrowse.daemonPending, { sessionId, machineId })).toEqual([
      {
        browseId,
        navSeq: 2,
        request: 'search',
        path: '/home/e2e',
        showHidden: false,
        filter: null,
        query: 'proj',
        kind: 'folder',
      },
    ]);

    // Ranked results: exact name, then prefix, then substring.
    const results = [
      searchEntry({ name: 'proj', path: '/home/e2e/proj', parentPath: '/home/e2e' }),
      searchEntry({
        name: 'proj-archive',
        path: '/home/e2e/proj-archive',
        parentPath: '/home/e2e',
      }),
      searchEntry({ name: 'my-project', path: '/home/e2e/my-project', parentPath: '/home/e2e' }),
    ];
    expect(
      await t.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId,
        navSeq: 2,
        result: searchReport({ results, truncated: true }),
      })
    ).toEqual({ outcome: 'applied' });

    const header = await t.query(api.folderBrowse.get, { sessionId, browseId });
    const stored = await t.query(api.folderBrowse.getSearchResult, { sessionId, browseId });

    expect(header).toMatchObject({ state: 'ready', request: 'search', navSeq: 2 });
    expect(stored?.seq).toBe(2);
    expect(stored?.results.map((entry) => entry.name)).toEqual([
      'proj',
      'proj-archive',
      'my-project',
    ]);
    expect(stored?.truncated).toBe(true);
    expect(stored?.complete).toBe(true);
    expect(await t.query(api.folderBrowse.getListing, { sessionId, browseId })).toMatchObject({
      seq: 1,
      path: '/home/e2e',
    });
  });
});
