import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

const CREATED_AT = Date.UTC(2026, 10, 3, 12);
const FLEET_IMAGE = 'chatroom-ephemeral:1.166.0';
const TYPE_LABEL = 'Ephemeral';

interface MixedSeed {
  client: ConvexHttpClient;
  sessionId: SessionId;
  ephemeralId: string;
  registeredId: string;
}

/**
 * One ephemeral machine through the host mirror mutation and one registered machine with a
 * connected daemon. `page` must already be authenticated, so both rows belong to its owner.
 */
async function seedMixedList(page: Page, prefix: string): Promise<MixedSeed> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());

  const registeredId = await seedConnectedMachine(client, sessionId, {
    hostname: `${prefix}-host`,
    idPrefix: `${prefix}-registered`,
  });

  const ephemeralId = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  await client.mutation(api.machines.writeEphemeralMachine, {
    sessionId,
    machineId: ephemeralId,
    hostname: `${prefix}-fleet`,
    os: 'linux',
    fleetState: 'running',
    fleetImage: FLEET_IMAGE,
    fleetCreatedAt: CREATED_AT,
  });

  return { client, sessionId, ephemeralId, registeredId };
}

function cardById(page: Page, machineId: string) {
  return page.locator(`[data-testid="machine-card"][data-machine-id="${machineId}"]`);
}

for (const viewport of VIEWPORTS) {
  test.describe(`ephemeral machine card (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test(
      'lists both machine kinds in one list and keeps the daemon surfaces on the registered card',
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        const prefix = `e2e-ephemeral-${viewport.name}`;
        const seed = await seedMixedList(page, prefix);

        await page.goto('/app/machines');

        const ephemeral = cardById(page, seed.ephemeralId);
        const registered = cardById(page, seed.registeredId);
        await expect(ephemeral).toBeVisible({ timeout: 15_000 });
        await expect(registered).toBeVisible({ timeout: 15_000 });

        // The mixed list keeps display-name order over both kinds.
        expect(
          await page
            .getByTestId('machine-card')
            .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-machine-id')))
        ).toEqual([seed.ephemeralId, seed.registeredId]);
        await expect(registered.getByTestId('machine-status')).toHaveText('Online');
        await expect(ephemeral.getByTestId('machine-type-label')).toHaveText(TYPE_LABEL);

        // The ephemeral card shows one fleet state, the image, the id and both dates.
        await expect(ephemeral.getByTestId('machine-status')).toHaveText('Running');
        await expect(ephemeral.getByTestId('machine-id')).toHaveText(seed.ephemeralId);
        await expect(ephemeral.getByTestId('machine-image')).toHaveText(FLEET_IMAGE);
        await expect(ephemeral.getByTestId('machine-created')).toHaveText(
          /^Created \w{3} \d{1,2}, \d{4}$/
        );
        await expect(ephemeral.getByTestId('machine-sync-line')).toHaveText(/^Synced /);
        await expect(ephemeral.getByTestId('machine-name')).toHaveText(`${prefix}-fleet`);

        // No daemon-only surface and no expander on the ephemeral card.
        await expect(ephemeral.getByTestId('machine-expander')).toHaveCount(0);
        await expect(ephemeral.getByTestId('machine-card-body')).toHaveCount(0);
        await expect(ephemeral.getByTestId('machine-status-dot')).toHaveCount(0);
        await expect(ephemeral.getByTestId('machine-harness-chip')).toHaveCount(0);
        await expect(ephemeral.getByTestId('machine-usage')).toHaveCount(0);
        await expect(ephemeral.getByTestId('machine-type-label')).toHaveCount(1);

        // The registered card keeps its current behaviour.
        await expect(registered.getByTestId('machine-type-label')).toHaveCount(0);
        await registered.getByTestId('machine-expander').click();
        await expect(registered.getByTestId('machine-card-body')).toBeVisible();

        // The new card fits the page at this width.
        const box = await ephemeral.boundingBox();
        if (!box) throw new Error('the ephemeral card should have a layout box');
        expect(box.width).toBe(viewport.width - 48);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
        ).toBe(false);
      }
    );

    test(
      'explains the unavailable actions, keeps the menu open and renames inline',
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        const prefix = `e2e-ephemeral-menu-${viewport.name}`;
        const seed = await seedMixedList(page, prefix);

        await page.goto('/app/machines');
        const ephemeral = cardById(page, seed.ephemeralId);
        await expect(ephemeral.getByTestId('machine-status')).toHaveText('Running', {
          timeout: 15_000,
        });

        await ephemeral.getByTestId('machine-actions-trigger').click();

        const items = page.getByRole('menuitem');
        await expect(items).toHaveCount(4);
        await expect(items.nth(0)).toContainText('Rename');
        await expect(items.nth(1)).toContainText('Export chatrooms');
        await expect(items.nth(2)).toContainText('Import chatrooms…');
        await expect(items.nth(3)).toContainText('Delete machine…');

        const exportItem = page.getByTestId('machine-action-export');
        const importItem = page.getByTestId('machine-action-import');
        const deleteItem = page.getByTestId('machine-action-delete');
        await expect(exportItem).toHaveAttribute('aria-disabled', 'true');
        await expect(importItem).toHaveAttribute('aria-disabled', 'true');
        await expect(deleteItem).toHaveAttribute('aria-disabled', 'true');
        await expect(page.getByTestId('machine-action-reason-export')).toHaveText(
          'Needs a machine daemon to read chatrooms'
        );
        await expect(page.getByTestId('machine-action-reason-import')).toHaveText(
          'Needs a machine daemon to create chatrooms'
        );
        await expect(page.getByTestId('machine-action-reason-delete')).toHaveText(
          'Delete it on the host: chatroom ephemeral machine delete'
        );

        // A disabled delete opens no dialog and leaves the menu open. The item ignores
        // pointer events, so the press lands on the popup exactly as the design states.
        await deleteItem.click({ force: true });
        await expect(page.getByTestId('delete-machine-dialog')).toHaveCount(0);
        await expect(page.getByRole('menu')).toBeVisible();

        // The menu stays inside the viewport at this width.
        const menuBox = await page.getByRole('menu').boundingBox();
        if (!menuBox) throw new Error('the menu should have a layout box');
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);

        // Rename stays available and saves on Enter.
        await page.getByTestId('machine-action-rename').click();
        const input = page.getByTestId('machine-alias-input');
        await expect(input).toBeFocused();
        await input.fill('Fleet Alias');
        await input.press('Enter');
        await expect(ephemeral.getByTestId('machine-name')).toHaveText('Fleet Alias');

        // The alias survives a reload, and the registered card is untouched.
        await page.reload();
        await expect(cardById(page, seed.ephemeralId).getByTestId('machine-name')).toHaveText(
          'Fleet Alias',
          { timeout: 15_000 }
        );
        await expect(cardById(page, seed.registeredId).getByTestId('machine-status')).toHaveText(
          'Online'
        );
      }
    );
  });
}
