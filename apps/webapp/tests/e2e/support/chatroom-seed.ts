import { expect, type Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { getConvexUrl } from './env';
import { dismissSetupChecklistIfShown } from './setup-checklist';

/** The authenticated session plus the backend client that acts as its user. */
export interface UserSession {
  client: ConvexHttpClient;
  sessionId: SessionId;
}

/** A chatroom created for the current test, with the client and session that own it. */
export interface SeededChatroom extends UserSession {
  chatroomId: Id<'chatroom_rooms'>;
}

/** Creates a Convex client for the same deployment the webapp reaches. */
function convexClient(): ConvexHttpClient {
  return new ConvexHttpClient(getConvexUrl());
}

/** Reads the session id the authenticated-page fixture stored in browser storage. */
export async function readSessionId(page: Page): Promise<SessionId> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  // SessionId is a branded string; the stored value is the id the backend issued.
  return rawSessionId as SessionId;
}

/** Reads the session id plus a Convex client that acts as its user. */
export async function userSession(page: Page): Promise<UserSession> {
  const sessionId = await readSessionId(page);
  return { client: convexClient(), sessionId };
}

/** Options for seeding a chatroom. */
export interface CreateChatroomOptions {
  /** Answer the Trio migration prompt so the setup checklist is the only first-run dialog. */
  dismissTrioMigrationPrompt?: boolean;
}

/** Creates a chatroom owned by the test's session. */
export async function createChatroom(
  page: Page,
  teamStructureId = 'duo@1',
  options: CreateChatroomOptions = {}
): Promise<SeededChatroom> {
  const session = await userSession(page);
  const chatroomId = await session.client.mutation(api.chatrooms.create, {
    sessionId: session.sessionId,
    teamStructureId,
  });
  if (options.dismissTrioMigrationPrompt) {
    await session.client.mutation(api.chatrooms.dismissTrioMigrationPrompt, {
      sessionId: session.sessionId,
      chatroomId,
    });
  }
  return { ...session, chatroomId };
}

/** Navigates to a chatroom and closes the setup checklist only when it appears. */
export async function openChatroom(page: Page, chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  await dismissSetupChecklistIfShown(page);
}

/** The document rows of a room, matched by timeline message type. */
export function documentRows(page: Page) {
  return page.locator('[data-testid="timeline-team-message"][data-message-type="document"]');
}

/** Asserts the document row with `label` exists exactly once and returns it. */
export function documentRowByLabel(page: Page, label: string) {
  const row = documentRows(page).filter({
    has: page.getByTestId('timeline-document-label').filter({ hasText: label }),
  });
  expect(row).toHaveCount(1);
  return row;
}
