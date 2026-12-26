import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

/**
 * Session-based timeline pages: the open latest session, the first session and the
 * pre-session page. A seeded room holds one unmarked message, then a New Session
 * marker with enough rows to scroll, then a second New Session marker. The test
 * walks all three pages and returns to the latest page at 375 px and 1280 px.
 */

const PRE_SESSION_MESSAGE = 'Pre-session opening message.';
const SESSION_ONE_MESSAGE = 'Session one opens here.';
const SESSION_TWO_MESSAGE = 'Session two opens here.';
const SESSION_ONE_FILLER_PREFIX = 'Session one filler row';
const SESSION_ONE_FILLER_COUNT = 10;

const PREV_NAME = 'Previous session page';
const JUMP_NAME = 'Jump to latest session page';
const NEXT_NAME = 'Next session page';

const VIEWPORTS = [
  { width: 375, height: 812, navigatorHeight: 62 },
  { width: 1280, height: 800, navigatorHeight: 82 },
] as const;

/** Seeds one user timeline row, then clears its active task so the next send writes a row. */
async function sendUserRow(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  startInNewSession?: boolean
): Promise<void> {
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content,
    type: 'message',
    ...(startInNewSession ? { startInNewSession: true } : {}),
  });
  const activeTasks = await client.query(api.tasks.listTasks, {
    sessionId,
    chatroomId,
    statusFilter: 'active',
  });
  for (const task of activeTasks) {
    await client.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId: task._id,
      force: true,
    });
  }
}

async function seedThreePages(page: Page): Promise<Id<'chatroom_rooms'>> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });

  await sendUserRow(client, sessionId, chatroomId, PRE_SESSION_MESSAGE);
  await sendUserRow(client, sessionId, chatroomId, SESSION_ONE_MESSAGE, true);
  for (let index = 0; index < SESSION_ONE_FILLER_COUNT; index += 1) {
    await sendUserRow(client, sessionId, chatroomId, `${SESSION_ONE_FILLER_PREFIX} ${index + 1}.`);
  }
  await sendUserRow(client, sessionId, chatroomId, SESSION_TWO_MESSAGE, true);
  return chatroomId;
}

for (const viewport of VIEWPORTS) {
  test.describe(
    `timeline session pages at ${viewport.width}px`,
    { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
    () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      test.describe.configure({ timeout: 120_000 });

      test('walks the latest session, the first session and the pre-session page', async ({
        authenticatedPage: page,
      }) => {
        const chatroomId = await seedThreePages(page);
        await page.goto(`/app/chatroom?id=${chatroomId}`);
        await dismissSetupChecklistIfShown(page);

        const navigator = page.getByTestId('conversation-page-navigator');
        const band = page.getByTestId('conversation-page-label');
        const list = page.getByTestId('conversation-message-list');
        const prevButton = page.getByRole('button', { name: PREV_NAME, exact: true });
        const jumpButton = page.getByRole('button', { name: JUMP_NAME, exact: true });
        const nextButton = page.getByRole('button', { name: NEXT_NAME, exact: true });
        const firstRow = list.locator('[data-message-id]').first();
        const firstUserRow = list.locator('[data-testid="timeline-user-message"]').first();
        const userRows = list.locator('[data-testid="timeline-user-message"]');

        const expectNavigatorHeight = async (expected: number) => {
          const box = await navigator.boundingBox();
          expect(box).not.toBeNull();
          expect(Math.abs(box!.height - expected)).toBeLessThanOrEqual(1);
        };

        const expectBandDoesNotWrap = async () => {
          const bandFits = await band.evaluate(
            (element) => element.scrollHeight <= element.clientHeight + 0.5
          );
          expect(bandFits).toBe(true);
          const label = band.locator('span').first();
          const labelFits = await label.evaluate(
            (element) => element.scrollHeight <= element.clientHeight + 0.5
          );
          expect(labelFits).toBe(true);
        };

        // On open: the open latest session page is selected.
        await expect(band).toHaveText('Session', { timeout: 15_000 });
        await expect(firstUserRow).toContainText(SESSION_TWO_MESSAGE, { timeout: 15_000 });
        await expect(firstRow.getByTestId('timeline-new-session-marker')).toBeVisible();
        await expect(list.getByTestId('timeline-new-session-marker')).toHaveCount(1);
        await expect(userRows).toHaveCount(1);
        await expect(prevButton).toBeEnabled();
        await expect(jumpButton).toBeDisabled();
        await expect(nextButton).toBeDisabled();
        await expect(page.getByLabel('Previous user message')).toHaveCount(0);
        await expect(page.getByLabel('Next user message')).toHaveCount(0);
        await expectNavigatorHeight(viewport.navigatorHeight);
        await expectBandDoesNotWrap();

        // Previous: the first session page holds its whole session, including its marker.
        await prevButton.click();
        await expect(band).toHaveText('Session');
        await expect(firstUserRow).toContainText(SESSION_ONE_MESSAGE, { timeout: 15_000 });
        await expect(firstRow.getByTestId('timeline-new-session-marker')).toBeVisible();
        await expect(list.getByTestId('timeline-new-session-marker')).toHaveCount(1);
        await expect(userRows).toHaveCount(SESSION_ONE_FILLER_COUNT + 1);
        await expect(list.getByText(SESSION_TWO_MESSAGE)).toHaveCount(0);
        await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
        await expect
          .poll(() => list.evaluate((element) => element.scrollHeight))
          .toBeGreaterThan(640);

        // Scroll the long session page, then Previous to the pre-session page.
        await list.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

        await prevButton.click();
        await expect(band).toHaveText('Before first session');
        await expect(firstUserRow).toContainText(PRE_SESSION_MESSAGE, { timeout: 15_000 });
        await expect(firstRow).toContainText(PRE_SESSION_MESSAGE);
        await expect(userRows).toHaveCount(1);
        await expect(page.getByTestId('timeline-new-session-marker')).toHaveCount(0);
        await expect(prevButton).toBeDisabled();
        await expect(jumpButton).toBeEnabled();
        await expect(nextButton).toBeEnabled();
        await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
        await expectNavigatorHeight(viewport.navigatorHeight);
        await expectBandDoesNotWrap();

        // Next: back to the first session page, with its marker as the first row.
        await nextButton.click();
        await expect(band).toHaveText('Session');
        await expect(firstUserRow).toContainText(SESSION_ONE_MESSAGE, { timeout: 15_000 });
        await expect(firstRow.getByTestId('timeline-new-session-marker')).toBeVisible();

        // Jump to latest: the second session page is open and selected.
        await jumpButton.click();
        await expect(band).toHaveText('Session');
        await expect(firstUserRow).toContainText(SESSION_TWO_MESSAGE, { timeout: 15_000 });
        await expect(firstRow.getByTestId('timeline-new-session-marker')).toBeVisible();
        await expect(prevButton).toBeEnabled();
        await expect(jumpButton).toBeDisabled();
        await expect(nextButton).toBeDisabled();
      });
    }
  );
}
