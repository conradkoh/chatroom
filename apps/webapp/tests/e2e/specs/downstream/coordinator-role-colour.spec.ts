import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

/**
 * The coordinator role colour, end to end.
 *
 * Computed colours, not class names: the point of the change is that a reader sees a
 * different colour, so only the resolved value proves it. Values come from globals.css.
 */

const MARKER = 'Coordinator colour marker';

const HANDOFF_CONTENT = [
  '## Summary',
  `${MARKER}: the coordinator role name has its own colour.`,
  '',
  '## Goal',
  'Show the delegation loop signal.',
].join('\n');

/** `--chatroom-status-info` light: #1d4ed8. Unchanged for every other role. */
const INFO_LIGHT = 'rgb(29, 78, 216)';
/** `--chatroom-status-info` dark: #60a5fa. */
const INFO_DARK = 'rgb(96, 165, 250)';
/** `--chatroom-status-coordination` light: #155e75 (cyan-800). */
const COORDINATION_LIGHT = 'rgb(21, 94, 117)';
/** `--chatroom-status-coordination` dark: #67e8f9 (cyan-300). */
const COORDINATION_DARK = 'rgb(103, 232, 249)';
/** `--chatroom-status-purple` light: #7c3aed — the handoff badge. */
const PURPLE_LIGHT = 'rgb(124, 58, 237)';

test.describe('Coordinator role colour', { tag: [TAG_DOWNSTREAM] }, () => {
  test('paints the coordinator role name cyan in light and dark mode at 375px', async ({
    authenticatedPage: page,
  }) => {
    const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
    expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
    const sessionId = rawSessionId as SessionId;
    const client = new ConvexHttpClient(getConvexUrl());
    const chatroomId = await client.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'trio@1',
    });

    // The conversation slice anchors at the latest user message, so write it before the handoff.
    await client.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Show me the coordinator handoff.',
      type: 'message',
    });
    const handoff = await client.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'coordinator',
      // Trio routes this pair; services/backend/convex/messages.spec.ts pins it.
      targetRole: 'specifier',
      content: HANDOFF_CONTENT,
    });
    expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);

    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`/app/chatroom?id=${chatroomId}`);

    // A seeded room may already be past setup; dismiss the dialog only when it appears.
    const setupWorkspaceDialog = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: 'Setup Workspace' }) });
    const setupShown = await setupWorkspaceDialog
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (setupShown) {
      await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
      await expect(setupWorkspaceDialog).toHaveCount(0);
    }

    const row = page.getByTestId('timeline-team-message').filter({ hasText: MARKER });
    const route = row.getByTestId('timeline-message-header-route');
    const coordinatorLabel = route.getByText('coordinator', { exact: true });
    const peerLabel = route.getByText('specifier', { exact: true });

    await test.step('light mode: the coordinator is cyan and the specifier stays blue', async () => {
      await expect(route).toBeVisible();
      await expect(coordinatorLabel).toHaveCSS('color', COORDINATION_LIGHT);
      await expect(peerLabel).toHaveCSS('color', INFO_LIGHT);
    });

    await test.step('the handoff badge stays purple beside the cyan route', async () => {
      await expect(row.getByText('handoff', { exact: true })).toHaveCSS('color', PURPLE_LIGHT);
      await expect(coordinatorLabel).toHaveCSS('color', COORDINATION_LIGHT);
    });

    await test.step('dark mode: the coordinator is cyan-300 and the specifier keeps blue-400', async () => {
      // `.dark` is exactly what the theme provider sets; this page has no harness toggle.
      await page.evaluate(() => {
        localStorage.setItem('theme', 'dark');
        document.documentElement.classList.add('dark');
      });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
        .toBe(true);
      await expect(coordinatorLabel).toHaveCSS('color', COORDINATION_DARK);
      await expect(peerLabel).toHaveCSS('color', INFO_DARK);
    });
  });
});
