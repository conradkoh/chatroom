/**
 * The login-code contract behind `chatroom auth login-url`.
 *
 * createLoginCode accepts a CLI session or a web session. The CLI command
 * mints a code with a `cliSessions` credential, and the browser half verifies
 * that code into its own `sessions` row. These specs pin the accepted
 * credential, the ownership of the code, the rejection paths, single use,
 * expiry, the rate limit, the disabled flag, and the single-active-code rule.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest } from 'convex-test';
import { beforeEach, expect, test, vi } from 'vitest';

import { modules, t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

const flagState = vi.hoisted(() => ({
  disableLogin: false,
  allowedSignupMethods: ['self'] as string[] | null,
}));

vi.mock('../config/featureFlags', () => ({
  featureFlags: {
    get disableLogin() {
      return flagState.disableLogin;
    },
    get allowedSignupMethods() {
      return flagState.allowedSignupMethods;
    },
  },
}));

beforeEach(() => {
  flagState.disableLogin = false;
});

async function createOwner(harness: typeof t, id: string): Promise<Id<'users'>> {
  const login = await harness.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return login.userId;
}

async function createCliSession(
  harness: typeof t,
  userId: Id<'users'>,
  id: string,
  isActive = true
): Promise<SessionId> {
  const sessionId = `cli-${id}`;
  await harness.run((ctx) =>
    ctx.db.insert('cliSessions', { sessionId, userId, isActive, createdAt: Date.now() })
  );
  return sessionId as SessionId;
}

test('creates a code for a CLI session and the browser verifies it', async () => {
  const userId = await createOwner(t, 'login-url-owner');
  const cliSessionId = await createCliSession(t, userId, 'login-url-cli');

  const created = await t.mutation(api.auth.createLoginCode, { sessionId: cliSessionId });
  expect(created.success).toBe(true);
  expect(created.code).toMatch(/^[A-Z0-9]{8}$/);
  expect(created.expiresAt).toBeGreaterThan(Date.now());

  const codeRow = await t.run((ctx) =>
    ctx.db
      .query('loginCodes')
      .withIndex('by_code', (q) => q.eq('code', created.code))
      .first()
  );
  expect(codeRow?.userId).toBe(userId);

  const browserSessionId = 'login-url-browser' as SessionId;
  const verified = await t.mutation(api.auth.verifyLoginCode, {
    sessionId: browserSessionId,
    code: created.code,
  });
  expect(verified.success).toBe(true);
  expect(verified.success && verified.user?._id).toBe(userId);

  const browserSession = await t.run((ctx) =>
    ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', browserSessionId))
      .first()
  );
  expect(browserSession?.userId).toBe(userId);
  expect(browserSession?.authMethod).toBe('login_code');

  const cliAsBrowser = await t.run((ctx) =>
    ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', cliSessionId))
      .first()
  );
  expect(cliAsBrowser).toBeNull();

  const cliRow = await t.run((ctx) =>
    ctx.db
      .query('cliSessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', cliSessionId))
      .first()
  );
  expect(cliRow?.isActive).toBe(true);
});

test('accepts a web session (regression)', async () => {
  const webSessionId = 'login-url-web-owner' as SessionId;
  await createOwner(t, webSessionId);

  const created = await t.mutation(api.auth.createLoginCode, { sessionId: webSessionId });
  expect(created.success).toBe(true);
  expect(created.code).toMatch(/^[A-Z0-9]{8}$/);
});

test('rejects an unknown session with UNAUTHORIZED and writes nothing', async () => {
  const harness = convexTest(schema, modules);

  await expect(
    harness.mutation(api.auth.createLoginCode, { sessionId: 'login-url-unknown' as SessionId })
  ).rejects.toMatchObject({
    data: { code: 'UNAUTHORIZED', message: 'You must be logged in to generate a login code' },
  });

  expect(await harness.run((ctx) => ctx.db.query('loginCodes').collect())).toHaveLength(0);
});

test('rejects an inactive CLI session with UNAUTHORIZED and writes nothing', async () => {
  const harness = convexTest(schema, modules);
  const userId = await createOwner(harness, 'login-url-revoked-owner');
  const cliSessionId = await createCliSession(harness, userId, 'login-url-revoked', false);

  await expect(
    harness.mutation(api.auth.createLoginCode, { sessionId: cliSessionId })
  ).rejects.toMatchObject({ data: { code: 'UNAUTHORIZED' } });

  expect(await harness.run((ctx) => ctx.db.query('loginCodes').collect())).toHaveLength(0);
});

test('the CLI code is the single active code and the profile page reads it', async () => {
  const webSessionId = 'login-url-profile-owner' as SessionId;
  const userId = await createOwner(t, webSessionId);
  const cliSessionId = await createCliSession(t, userId, 'login-url-profile-cli');

  const browserCode = await t.mutation(api.auth.createLoginCode, { sessionId: webSessionId });
  const cliCode = await t.mutation(api.auth.createLoginCode, { sessionId: cliSessionId });
  expect(cliCode.code).not.toBe(browserCode.code);

  expect(await t.query(api.auth.checkCodeValidity, { code: browserCode.code })).toBe(false);

  const active = await t.query(api.auth.getActiveLoginCode, { sessionId: webSessionId });
  expect(active).toMatchObject({
    success: true,
    code: cliCode.code,
    expiresAt: cliCode.expiresAt,
  });

  const rows = await t.run(async (ctx) => {
    const all = await ctx.db.query('loginCodes').collect();
    return all.filter((row) => row.userId === userId);
  });
  expect(rows).toHaveLength(1);
});

test('rejects code creation when login is disabled', async () => {
  const userId = await createOwner(t, 'login-url-disabled-owner');
  const cliSessionId = await createCliSession(t, userId, 'login-url-disabled-cli');
  flagState.disableLogin = true;

  await expect(
    t.mutation(api.auth.createLoginCode, { sessionId: cliSessionId })
  ).rejects.toMatchObject({ data: { code: 'FEATURE_DISABLED' } });

  const rows = await t.run(async (ctx) => {
    const all = await ctx.db.query('loginCodes').collect();
    return all.filter((row) => row.userId === userId);
  });
  expect(rows).toHaveLength(0);
});

test('a CLI code works once and a second browser gets invalid_code', async () => {
  const userId = await createOwner(t, 'login-url-single-owner');
  const cliSessionId = await createCliSession(t, userId, 'login-url-single-cli');
  const created = await t.mutation(api.auth.createLoginCode, { sessionId: cliSessionId });

  const firstSessionId = 'login-url-single-browser-1' as SessionId;
  const first = await t.mutation(api.auth.verifyLoginCode, {
    sessionId: firstSessionId,
    code: created.code,
  });
  expect(first.success).toBe(true);

  const secondSessionId = 'login-url-single-browser-2' as SessionId;
  const second = await t.mutation(api.auth.verifyLoginCode, {
    sessionId: secondSessionId,
    code: created.code,
  });
  expect(second).toMatchObject({ success: false, reason: 'invalid_code' });

  const secondSession = await t.run((ctx) =>
    ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', secondSessionId))
      .first()
  );
  expect(secondSession).toBeNull();
});

test('an expired code is rejected, deleted, and creates no session', async () => {
  const userId = await createOwner(t, 'login-url-expired-owner');
  const now = Date.now();
  await t.run((ctx) =>
    ctx.db.insert('loginCodes', {
      code: 'EXPD1234',
      userId,
      createdAt: now - 120_000,
      expiresAt: now - 60_000,
    })
  );

  const browserSessionId = 'login-url-expired-browser' as SessionId;
  const result = await t.mutation(api.auth.verifyLoginCode, {
    sessionId: browserSessionId,
    code: 'EXPD1234',
  });
  expect(result).toMatchObject({ success: false, reason: 'code_expired' });

  const codeRow = await t.run((ctx) =>
    ctx.db
      .query('loginCodes')
      .withIndex('by_code', (q) => q.eq('code', 'EXPD1234'))
      .first()
  );
  expect(codeRow).toBeNull();

  const browserSession = await t.run((ctx) =>
    ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', browserSessionId))
      .first()
  );
  expect(browserSession).toBeNull();
});

test('five failed attempts lock the browser session', async () => {
  const browserSessionId = 'login-url-rate-limit' as SessionId;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await t.mutation(api.auth.verifyLoginCode, {
      sessionId: browserSessionId,
      code: `BAD0000${attempt}`,
    });
    expect(result).toMatchObject({ success: false, reason: 'invalid_code' });
  }

  const locked = await t.mutation(api.auth.verifyLoginCode, {
    sessionId: browserSessionId,
    code: 'GOOD1234',
  });
  expect(locked).toMatchObject({ success: false, reason: 'rate_limited' });
  expect('retryAfter' in locked ? locked.retryAfter : undefined).toBeGreaterThan(0);
});
