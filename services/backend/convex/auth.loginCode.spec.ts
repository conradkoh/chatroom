/**
 * auth.createLoginCode accepts a CLI session or a web session.
 *
 * The CLI command `chatroom auth login-url` mints a code with a `cliSessions`
 * credential. The browser half verifies that code into its own `sessions` row.
 * These specs pin the accepted credential, the ownership of the code, the
 * rejection paths, and the single-active-code rule.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest } from 'convex-test';
import { expect, test } from 'vitest';

import { modules, t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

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
