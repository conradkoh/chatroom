import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import { TAG_DOWNSTREAM } from '../../support/tags';

/**
 * Every team's entry-point role colour, end to end.
 *
 * Computed colours, not class names: the point of the change is that a reader sees a
 * different colour, so only the resolved value proves it. Values come from globals.css.
 */

/** `--chatroom-status-info` light: #1d4ed8. Unchanged for every non-entry role. */
const INFO_LIGHT = 'rgb(29, 78, 216)';
/** `--chatroom-status-info` dark: #60a5fa. */
const INFO_DARK = 'rgb(96, 165, 250)';
/** `--chatroom-status-coordination` light: #155e75 (cyan-800). */
const COORDINATION_LIGHT = 'rgb(21, 94, 117)';
/** `--chatroom-status-coordination` dark: #67e8f9 (cyan-300). */
const COORDINATION_DARK = 'rgb(103, 232, 249)';
/** `--chatroom-status-purple` light: #7c3aed — the handoff badge. */
const PURPLE_LIGHT = 'rgb(124, 58, 237)';

interface TeamColourCase {
  /** Versioned team preset passed to `chatrooms.create`. */
  teamStructureId: string;
  /** The team's entry point: the role that must show the coordination colour. */
  entryRole: string;
  /** A non-entry team role: the peer that must stay informational blue. */
  peerRole: string;
}

/** One row per preset. The roles match `TEAM_PRESETS` entry points and team membership. */
const TEAM_COLOUR_CASES: TeamColourCase[] = [
  { teamStructureId: 'trio@1', entryRole: 'coordinator', peerRole: 'specifier' },
  { teamStructureId: 'duo@1', entryRole: 'planner', peerRole: 'builder' },
  { teamStructureId: 'solo@1', entryRole: 'solo', peerRole: 'reviewer' },
];

/** `.dark` is exactly what the theme provider sets; this page has no harness toggle. */
async function applyDarkMode(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.setItem('theme', 'dark');
    document.documentElement.classList.add('dark');
  });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(true);
}

test.describe('Team entry-point role colour', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  test('paints each entry role cyan and its peer blue at 375px', async ({
    authenticatedPage: page,
  }) => {
    for (const { teamStructureId, entryRole, peerRole } of TEAM_COLOUR_CASES) {
      const marker = `entry-point colour marker ${teamStructureId}`;

      await test.step(`${teamStructureId}: ${entryRole} cyan, ${peerRole} blue`, async () => {
        await page.evaluate(() => {
          localStorage.setItem('theme', 'light');
          document.documentElement.classList.remove('dark');
        });
        const { client, sessionId, chatroomId } = await createChatroom(page, teamStructureId, {
          dismissTrioMigrationPrompt: teamStructureId === 'trio@1',
        });

        // The conversation slice anchors at the latest user message, so write it before the handoff.
        await client.mutation(api.messages.sendMessage, {
          sessionId,
          chatroomId,
          senderRole: 'user',
          content: `Show me the ${entryRole} handoff.`,
          type: 'message',
        });
        const handoff = await client.mutation(api.messages.handoff, {
          sessionId,
          chatroomId,
          senderRole: entryRole,
          targetRole: peerRole,
          content: [
            '## Summary',
            `${marker}.`,
            '',
            '## Goal',
            'Show the delegation loop signal.',
          ].join('\n'),
        });
        expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);

        await page.setViewportSize({ width: 375, height: 667 });
        await openChatroom(page, chatroomId);

        const row = page.getByTestId('timeline-team-message').filter({ hasText: marker });
        const route = row.getByTestId('timeline-message-header-route');
        const entryLabel = route.getByText(entryRole, { exact: true });
        const peerLabel = route.getByText(peerRole, { exact: true });

        await test.step(`light mode: ${entryRole} is cyan and ${peerRole} stays blue`, async () => {
          await expect(route).toBeVisible();
          await expect(entryLabel).toHaveCSS('color', COORDINATION_LIGHT);
          await expect(peerLabel).toHaveCSS('color', INFO_LIGHT);
        });

        await test.step('the handoff badge stays purple beside the cyan route', async () => {
          await expect(row.getByText('handoff', { exact: true })).toHaveCSS('color', PURPLE_LIGHT);
          await expect(entryLabel).toHaveCSS('color', COORDINATION_LIGHT);
        });

        await test.step(`dark mode: ${entryRole} is cyan-300 and ${peerRole} keeps blue-400`, async () => {
          await applyDarkMode(page);
          await expect(entryLabel).toHaveCSS('color', COORDINATION_DARK);
          await expect(peerLabel).toHaveCSS('color', INFO_DARK);
        });
      });
    }
  });
});
