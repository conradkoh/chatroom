import { api } from '@workspace/backend/convex/_generated/api';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, userSession } from '../../support/chatroom-seed';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

/**
 * The product's primary loop: a user types into the main composer and the room takes the
 * work. No other spec sends from the main composer; the others seed their messages through
 * the backend. This is the only test that proves the composer, its send control and the
 * routing contract still work together.
 *
 * Runs on every pull request: `pnpm e2e:main`.
 */

const MESSAGE = 'Send the release notes from the main composer.';
/** duo@1's team entry point, so a user message routes here (packages/shared/src/domain/team-presets.ts). */
const ENTRY_POINT_ROLE = 'planner';

test.describe('Main composer send', { tag: [TAG_DOWNSTREAM, TAG_MAIN] }, () => {
  // The cold dev boot compiles /login during the fixture login, which runs before the body.
  test.describe.configure({ timeout: 120_000 });
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('sends a typed message from the main composer and routes it to the team entry point', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await createChatroom(page);

    await page.goto(`/app/chatroom?id=${chatroomId}`);

    // The test creates this room itself and seeds no message, so the setup checklist always
    // opens over the composer, and its backdrop would swallow the send click. A seeded room
    // can be past setup, which is why `documents.spec.ts` waits for the dialog tolerantly.
    const setupWorkspaceDialog = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: 'Setup Workspace' }),
    });
    await expect(setupWorkspaceDialog).toBeVisible({ timeout: 30_000 });
    await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
    await expect(setupWorkspaceDialog).toHaveCount(0);

    const composer = page.getByPlaceholder('Type a message...');
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await expect(composer).toBeEditable();

    const sendButton = page
      .locator('[data-main-chat-composer]')
      .getByRole('button', { name: 'Send message' });

    await composer.pressSequentially(MESSAGE);
    // The send control is disabled until the composer holds text, so this also proves the
    // composer is hydrated and owns the typed value.
    await expect(sendButton).toBeEnabled({ timeout: 15_000 });
    await sendButton.click();

    // The timeline row, and the route the send resolved for the team entry point.
    const row = page.locator('[data-testid="timeline-user-message"]').filter({ hasText: MESSAGE });
    await expect(row).toBeVisible({ timeout: 15_000 });
    const route = row.getByTestId('timeline-message-route');
    await expect(route).toContainText('user');
    await expect(route).toContainText(ENTRY_POINT_ROLE);

    // The composer clears only after the write succeeds.
    await expect(composer).toHaveValue('');

    // The same mutation creates one pending task, addressed to the team entry point and
    // holding the typed text. This read is deliberate beside the row assertion: the row
    // proves the visible route, the task proves the write.
    const activeTasks = await client.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
      limit: 10,
    });
    expect(activeTasks).toHaveLength(1);
    expect(activeTasks[0]).toMatchObject({
      content: MESSAGE,
      assignedTo: ENTRY_POINT_ROLE,
    });
  });

  test('focuses the main composer when a chatroom is opened from the /app listing', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await createChatroom(page, 'duo@1', {
      dismissTrioMigrationPrompt: true,
    });

    // Seed history so the room is past setup: no setup dialog opens over the
    // composer and steals focus after the composer mounts.
    await client.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Seed history so the room opens past setup.',
      type: 'message',
    });

    // The listing path never requests pending composer focus (only Cmd+K and
    // run-in-chatroom do), so this pins mount focus on the composer itself.
    await page.goto('/app');
    const card = page.locator(
      `[data-chatroom-id="${chatroomId}"] [data-testid="chatroom-card-surface"]`
    );
    await expect(card).toBeVisible({ timeout: 15_000 });
    await card.click();

    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${chatroomId}`), {
      timeout: 15_000,
    });
    await expect(page.getByPlaceholder('Type a message...')).toBeFocused({ timeout: 15_000 });
  });

  test.describe('New Session marker', () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test('marks only the message that started a new session, at 375, 320 and 640px', async ({
      authenticatedPage: page,
    }) => {
      const { client, sessionId } = await userSession(page);

      // A fresh room has no pending task, so the first send writes a timeline row
      // instead of a queued row.
      const openEmptyChatroom = async () => {
        const chatroomId = await client.mutation(api.chatrooms.create, {
          sessionId,
          teamStructureId: 'duo@1',
        });
        await page.goto(`/app/chatroom?id=${chatroomId}`);
        const setupWorkspaceDialog = page.getByRole('dialog').filter({
          has: page.getByRole('heading', { name: 'Setup Workspace' }),
        });
        await expect(setupWorkspaceDialog).toBeVisible({ timeout: 30_000 });
        await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
        await expect(setupWorkspaceDialog).toHaveCount(0);
      };

      await openEmptyChatroom();

      const composer = page.getByPlaceholder('Type a message...');
      await expect(composer).toBeEditable({ timeout: 15_000 });
      const sendButton = page
        .locator('[data-main-chat-composer]')
        .getByRole('button', { name: 'Send message' });
      const toggle = page.getByTestId('planner-new-session-toggle');

      const send = async (text: string) => {
        await composer.pressSequentially(text);
        await expect(sendButton).toBeEnabled({ timeout: 15_000 });
        await sendButton.click();
        const row = page.locator('[data-testid="timeline-user-message"]').filter({ hasText: text });
        await expect(row).toBeVisible({ timeout: 15_000 });
        return row;
      };

      // First message: marker on, one send.
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      const marked = await send('Start a new session with this message.');
      const marker = marked.getByTestId('timeline-new-session-marker');
      await expect(marker).toBeVisible();
      await expect(marker).toHaveAttribute('aria-label', 'Started a new session');
      // Resolved token, light mode: --chatroom-status-warning #b45309.
      await expect(marker).toHaveCSS('color', 'rgb(180, 83, 9)');
      // The toggle is one-shot.
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');

      // The navigator names the session grouping and keeps the label band.
      const navigator = page.getByTestId('conversation-page-navigator');
      const pageLabel = page.getByTestId('conversation-page-label');
      const expectNavigatorHeight = async (expected: number) => {
        const box = await navigator.boundingBox();
        expect(box).not.toBeNull();
        expect(Math.abs(box!.height - expected)).toBeLessThanOrEqual(1);
      };

      // Session-based navigator: the only page is the open latest session page.
      await expect(page.getByRole('button', { name: 'Previous session page' })).toBeDisabled();
      await expect(
        page.getByRole('button', { name: 'Jump to latest session page' })
      ).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Next session page' })).toBeDisabled();
      await expect(pageLabel).toHaveText('Session');
      await expect(page.getByLabel('Previous user message')).toHaveCount(0);
      await expect(page.getByLabel('Next user message')).toHaveCount(0);
      const messageList = page.getByTestId('conversation-message-list');
      const firstRow = messageList.locator('[data-message-id]').first();
      const firstUserRow = messageList.locator('[data-testid="timeline-user-message"]').first();
      await expect(firstUserRow).toHaveText(/Start a new session with this message\./);
      await expect(firstRow.getByTestId('timeline-new-session-marker')).toBeVisible();

      // The header row keeps its 32px height and never overflows at the smallest width.
      for (const width of [320, 375, 640]) {
        await page.setViewportSize({ width, height: 800 });
        if (width === 320 || width === 640) await expectNavigatorHeight(62);
        const header = marked.getByTestId('timeline-message-header');
        const headerRow = header.locator(':scope > div').first();
        const headerBox = await headerRow.boundingBox();
        expect(headerBox?.height).toBeCloseTo(32, 0);
        await expect(headerRow).not.toHaveClass(/flex-wrap/);
        expect(await marker.isVisible()).toBe(true);
        expect(await headerRow.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
        await expect(marked.getByTestId('timeline-message-route')).toContainText('user');
        await expect(marked.getByTestId('timeline-message-route')).toContainText('planner');
      }

      await page.setViewportSize({ width: 1280, height: 800 });
      await expectNavigatorHeight(82);

      // A second fresh room proves the unmarked case. The first room has a pending
      // task, so a second send there would queue and never reach the timeline.
      await page.setViewportSize({ width: 375, height: 812 });
      await openEmptyChatroom();
      const plain = await send('Continue in the same session.');
      await expect(plain.getByTestId('timeline-new-session-marker')).toHaveCount(0);
    });
  });
});
