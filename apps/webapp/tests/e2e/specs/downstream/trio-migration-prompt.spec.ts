import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, mainFlowTag } from '../../support/tags';

const TITLE = 'Move this chatroom to Trio v2?';
const DESCRIPTION = 'Trio is retired. Trio v2 is the new team for this chatroom.';
const CURRENT_ROLES = 'coordinator · specifier · builder';
const NEW_ROLES = 'coordinator · prime · refine';
const EFFECTS = [
  'Copies your Trio favourite models to Trio v2 on every machine. Existing Trio v2 favourites stay.',
  'Stops any running or starting agents in this chatroom.',
  'Starts nothing automatically. Start the new team when you are ready.',
];
const NOTE = 'You can still switch teams later in Settings → Team or the Agents panel.';
const MOVED_NOTICE =
  'Moved to Trio v2. Your favourite models are ready — start the team when you are ready.';

/** 328px dialog at a 360px viewport: the 16px inset on each side of `calc(100% - 2rem)`. */
const MOBILE_DIALOG_WIDTH = 328;
const MOBILE_BUTTON_WIDTH = 276;
const MOBILE_BUTTON_HEIGHT = 36;

interface Seeded {
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
}

async function seedTrioRoom(page: Page): Promise<Seeded> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
  return { sessionId, chatroomId };
}

function prompt(page: Page): Locator {
  return page.getByTestId('trio-migration-prompt');
}

/**
 * The dialog content animates in with a `zoom-in-95` scale, so a geometry read during the
 * entrance returns a scaled box. Settle every animation in the dialog subtree before measuring.
 * Only `finished` counts as settled.
 */
async function waitForPromptSettled(dialog: Locator): Promise<void> {
  await expect
    .poll(() =>
      dialog.evaluate(
        (element) =>
          element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.playState !== 'finished').length
      )
    )
    .toBe(0);
}

function teamTrigger(page: Page): Locator {
  return page.getByRole('button', { name: /^Chatroom: .*\. Open menu$/ });
}

/** Opens the chatroom title menu and picks Settings, then the Team tab. */
async function openSettingsTeamTab(page: Page): Promise<void> {
  await teamTrigger(page).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Team', exact: true }).click();
  await expect(page.getByText('Team Configuration')).toBeVisible();
}

test.describe('Trio migration prompt', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe('1440×1000', () => {
    test.use({ viewport: { width: 1440, height: 1000 } });

    test(
      'offers the move on first open, moves in one click, and stays dismissed on reload',
      { tag: mainFlowTag(true) },
      async ({ authenticatedPage: page }) => {
        const { chatroomId } = await seedTrioRoom(page);
        await page.goto(`/app/chatroom?id=${chatroomId}`);

        const dialog = prompt(page);
        await expect(dialog).toBeVisible({ timeout: 15_000 });

        await test.step('the prompt is the only auto-opened dialog', async () => {
          await expect(page.getByRole('dialog')).toHaveCount(1);
          await expect(
            page.getByRole('heading', { name: /^(Setup Workspace|Agent Team)$/ })
          ).toHaveCount(0);
        });

        await test.step('the prompt renders the accepted copy', async () => {
          await expect(dialog.getByText(TITLE)).toBeVisible();
          await expect(dialog.getByText(DESCRIPTION)).toBeVisible();
          await expect(dialog.getByText('Current')).toBeVisible();
          await expect(dialog.getByText('New', { exact: true })).toBeVisible();
          await expect(dialog.getByText('Trio', { exact: true })).toBeVisible();
          await expect(dialog.getByText('Trio v2', { exact: true })).toBeVisible();
          await expect(dialog.getByText(CURRENT_ROLES)).toBeVisible();
          await expect(dialog.getByText(NEW_ROLES)).toBeVisible();
          for (const effect of EFFECTS) {
            await expect(dialog.getByText(effect)).toBeVisible();
          }
          await expect(dialog.getByText(NOTE)).toBeVisible();
          await expect(dialog.getByTestId('trio-migration-move')).toHaveText('Move to Trio v2');
          await expect(dialog.getByTestId('trio-migration-dismiss')).toHaveText("Don't ask again");
          await expect(dialog.getByTestId('trio-migration-move')).toBeEnabled();
          await expect(dialog.getByTestId('trio-migration-dismiss')).toBeEnabled();
        });

        await test.step('one click moves the room and closes the prompt', async () => {
          await dialog.getByTestId('trio-migration-move').click();
          await expect(dialog).toHaveCount(0);

          const sidebar = page.getByTestId('agent-sidebar');
          await expect(sidebar.getByRole('button', { name: 'Trio v2' })).toBeVisible({
            timeout: 15_000,
          });
          await expect(page.getByTestId('agent-action-feedback')).toContainText(MOVED_NOTICE);
          for (const role of ['coordinator', 'prime', 'refine']) {
            await expect(sidebar.getByTestId(`agent-sidebar-row-${role}`)).toContainText('OFFLINE');
          }
        });

        await test.step('a reload shows no prompt', async () => {
          await page.reload();
          await expect(page.locator('[data-main-chat-composer]').first()).toBeVisible({
            timeout: 15_000,
          });
          await expect(prompt(page)).toHaveCount(0);
        });
      }
    );

    test('closing without dismissing shows the header setup button and returns on reload', async ({
      authenticatedPage: page,
    }) => {
      const { chatroomId } = await seedTrioRoom(page);
      await page.goto(`/app/chatroom?id=${chatroomId}`);

      const dialog = prompt(page);
      await expect(dialog).toBeVisible({ timeout: 15_000 });

      await dialog.getByTestId('trio-migration-close').click();
      await expect(dialog).toHaveCount(0);

      // The room is still in setup mode and the offer is unanswered: the header button is back.
      await expect(page.getByRole('button', { name: 'Open setup' })).toBeVisible();

      await page.reload();
      await expect(prompt(page)).toBeVisible({ timeout: 15_000 });
    });

    test("Don't ask again persists on the server across tabs and reloads", async ({
      authenticatedPage: page,
    }) => {
      const { chatroomId } = await seedTrioRoom(page);
      await page.goto(`/app/chatroom?id=${chatroomId}`);

      const dialog = prompt(page);
      await expect(dialog).toBeVisible({ timeout: 15_000 });

      await dialog.getByTestId('trio-migration-dismiss').click();
      await expect(dialog).toHaveCount(0);

      // A second tab of the same browser shares the session but starts from a fresh page load.
      const secondTab = await page.context().newPage();
      await secondTab.goto(`/app/chatroom?id=${chatroomId}`);
      await expect(secondTab.locator('[data-main-chat-composer]').first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(prompt(secondTab)).toHaveCount(0);
      await secondTab.close();

      await page.reload();
      await expect(page.locator('[data-main-chat-composer]').first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(prompt(page)).toHaveCount(0);

      // The room stayed on Trio.
      await expect(
        page.getByTestId('agent-sidebar').getByRole('button', { name: 'Trio' })
      ).toBeVisible();
    });

    test('hides Trio from both web pickers while showing it as the current team', async ({
      authenticatedPage: page,
    }) => {
      const { chatroomId } = await seedTrioRoom(page);
      await page.goto(`/app/chatroom?id=${chatroomId}`);

      const dialog = prompt(page);
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await dialog.getByTestId('trio-migration-close').click();
      await expect(dialog).toHaveCount(0);

      await test.step('the Agents panel selector offers only Duo, Solo, and Trio v2', async () => {
        const sidebar = page.getByTestId('agent-sidebar');
        const trigger = sidebar.getByRole('button', { name: 'Trio', exact: true });
        await expect(trigger).toBeVisible();
        await trigger.click();

        const options = page.getByRole('option');
        await expect(options).toHaveCount(3);
        await expect(page.getByRole('option', { name: /^Duo/ })).toBeVisible();
        await expect(page.getByRole('option', { name: /^Solo/ })).toBeVisible();
        await expect(page.getByRole('option', { name: /^Trio v2/ })).toBeVisible();
        for (const option of await options.all()) {
          await expect(option).toHaveAttribute('aria-selected', 'false');
        }
        await page.keyboard.press('Escape');
      });

      await test.step('Settings → Team shows Trio as current and hides it from Select Team', async () => {
        await openSettingsTeamTab(page);

        await expect(page.getByText('Current Team')).toBeVisible();
        await expect(page.getByRole('dialog').getByText('Trio', { exact: true })).toBeVisible();
        await expect(page.getByText('Entry point: coordinator')).toBeVisible();

        // A team card button joins its name and description with no separator, so the
        // name prefix has no word boundary after it.
        const selectTeamCardNames = await page
          .locator('[data-slot="fixed-modal-body"] button')
          .filter({ hasText: /^(Duo|Solo|Trio v2)/ })
          .evaluateAll((buttons) =>
            buttons.map((button) => button.textContent?.match(/^(Duo|Solo|Trio v2)/)?.[1] ?? '')
          );
        expect(selectTeamCardNames).toEqual(['Duo', 'Solo', 'Trio v2']);
        await expect(page.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
      });
    });
  });

  test.describe('360×800', () => {
    test.use({ viewport: { width: 360, height: 800 } });

    test('fits the mobile dialog width with a stacked footer and still moves in one click', async ({
      authenticatedPage: page,
    }) => {
      const { chatroomId } = await seedTrioRoom(page);
      await page.goto(`/app/chatroom?id=${chatroomId}`);

      const dialog = prompt(page);
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await waitForPromptSettled(dialog);

      const dialogBox = await dialog.boundingBox();
      expect(dialogBox).not.toBeNull();
      expect(Math.round(dialogBox!.width)).toBe(MOBILE_DIALOG_WIDTH);
      expect(Math.round(dialogBox!.x)).toBe(16);

      const move = dialog.getByTestId('trio-migration-move');
      const dismiss = dialog.getByTestId('trio-migration-dismiss');
      const moveBox = await move.boundingBox();
      const dismissBox = await dismiss.boundingBox();
      expect(moveBox).not.toBeNull();
      expect(dismissBox).not.toBeNull();
      expect(Math.round(moveBox!.width)).toBe(MOBILE_BUTTON_WIDTH);
      expect(Math.round(dismissBox!.width)).toBe(MOBILE_BUTTON_WIDTH);
      expect(Math.round(moveBox!.height)).toBe(MOBILE_BUTTON_HEIGHT);
      expect(Math.round(dismissBox!.height)).toBe(MOBILE_BUTTON_HEIGHT);
      // Stacked: the primary move button sits above the dismiss button.
      expect(moveBox!.y).toBeLessThan(dismissBox!.y);

      await move.click();
      await expect(dialog).toHaveCount(0);

      // Below `md` the agent panel is an off-canvas overlay; open it from the header menu.
      await teamTrigger(page).click();
      await page.getByRole('menuitem', { name: 'Show Agent Sidebar' }).click();
      const sidebar = page.getByTestId('agent-sidebar');
      await expect(sidebar.getByRole('button', { name: 'Trio v2' })).toBeVisible({
        timeout: 15_000,
      });
    });
  });
});
