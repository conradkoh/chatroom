import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom } from '../../support/chatroom-seed';
import {
  APP_LISTING_VIEWPORTS,
  CHILD_NAMES,
  DESKTOP_CARD_CELL_WIDTH,
  RECOVERY_NAMES,
  expectListingGroupGeometry,
  expectListingRowsAttached,
  expectNoHorizontalScroll,
  listingThemeColors,
  seedAllPhases,
  seedChildPages,
  seedRecoveryScenario,
  seedSingleReadyChild,
  setTheme,
  waitForAppListingReady,
  type ListingSurface,
  type ListingTheme,
} from '../../support/ephemeral-chatroom-surfaces';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

/**
 * The `/app` listing matrix for ephemeral children.
 *
 * Each viewport and view combination runs as its own test so the cases spread
 * across CI workers instead of one test looping the whole matrix. The light
 * and dark theme comparison stays inside the per-view test.
 */

test.describe('ephemeral chatroom /app listing', { tag: [TAG_DOWNSTREAM] }, () => {
  // Each case above seeds one room and checks one viewport/view pair, so the
  // suite-wide 120s bound applies. The 240s bound belonged to the old mega-test.
  test.describe.configure({ timeout: 120_000 });
  for (const viewport of APP_LISTING_VIEWPORTS) {
    for (const view of ['grid', 'table'] as const) {
      test(
        `renders compact listing rows in ${view} view in both themes at ${viewport.name}`,
        { tag: [TAG_MAIN] },
        async ({ authenticatedPage: page }) => {
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const room = await createChatroom(page);
          await seedAllPhases(room);

          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await page.goto('/app');

          const group = page.getByTestId('listing-ephemeral-children');
          type ThemeColors = { border: string; name: string };
          type RowBox = { width: number; height: number };
          const themeColors: Record<ListingTheme, ThemeColors | undefined> = {
            light: undefined,
            dark: undefined,
          };
          const rowBoxes: Record<ListingTheme, RowBox | undefined> = {
            light: undefined,
            dark: undefined,
          };

          for (const theme of ['light', 'dark'] as const) {
            await setTheme(page, theme);
            await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
            const surface: ListingSurface = view === 'grid' ? 'card' : 'table';
            await expect(group).toBeVisible({ timeout: 15_000 });
            await expect(group).toHaveAttribute('data-surface', surface);
            await expect(group).toHaveClass(surface === 'card' ? /border-t/ : /border-b/);
            await expectNoHorizontalScroll(page);
            await expectListingGroupGeometry(group, surface, viewport.width);

            if (surface === 'card') {
              const cardCell = page.locator(
                `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
              );
              const expectedCellWidth = DESKTOP_CARD_CELL_WIDTH[viewport.width];
              if (expectedCellWidth !== undefined) {
                const cellBox = await cardCell.boundingBox();
                expect(cellBox).not.toBeNull();
                expect(Math.abs(cellBox!.width - expectedCellWidth)).toBeLessThanOrEqual(1);
              }
              const cardSurface = cardCell.locator('[data-testid="chatroom-card-surface"]');
              const parentName = cardSurface.locator('[role="button"] span.text-xs').first();
              await expectListingRowsAttached(group, cardSurface, parentName, viewport.width);
            } else {
              const table = group.locator('xpath=..');
              const parentName = group
                .locator('xpath=preceding-sibling::*[1]')
                .locator('span.text-xs')
                .first();
              await expectListingRowsAttached(group, table, parentName, viewport.width);
            }

            themeColors[theme] = await listingThemeColors(group, surface);
            const box = await group
              .locator('[data-testid="ephemeral-child-row"][data-phase="ready"]')
              .boundingBox();
            expect(box).not.toBeNull();
            rowBoxes[theme] = { width: Math.round(box!.width), height: Math.round(box!.height) };

            const readyRow = group.locator(
              '[data-testid="ephemeral-child-row"][data-phase="ready"]'
            );
            await readyRow.getByRole('button', { name: 'Chatroom actions' }).click();
            const completeItem = page.getByRole('menuitem', { name: 'Mark as Complete' });
            await expect(completeItem).not.toHaveClass(/text-chatroom-status-error/);
            const completeIcon = completeItem.locator('svg');
            await expect(completeIcon).toHaveClass(/text-chatroom-status-error/);
            await expect(completeIcon).toHaveCSS(
              'color',
              theme === 'light' ? 'rgb(185, 28, 28)' : 'rgb(248, 113, 113)'
            );
            await expect(completeItem).toHaveCSS(
              'color',
              theme === 'light' ? 'rgb(23, 23, 23)' : 'rgb(250, 250, 250)'
            );
            const siblingItem = page.getByRole('menuitem', { name: 'Mark as Sensitive' });
            expect(await completeItem.evaluate((el) => getComputedStyle(el).color)).toBe(
              await siblingItem.evaluate((el) => getComputedStyle(el).color)
            );
            await page.keyboard.press('Escape');
            await expect(page.getByRole('menu')).toHaveCount(0);
            await expectNoHorizontalScroll(page);
          }

          const light = themeColors.light;
          const dark = themeColors.dark;
          expect(light).toBeDefined();
          expect(dark).toBeDefined();
          expect(dark!.border).not.toBe(light!.border);
          expect(dark!.name).not.toBe(light!.name);
          expect(rowBoxes.dark).toEqual(rowBoxes.light);
        }
      );
    }
  }

  test('marks a completed chatroom as current from the Complete tab at 268px', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const room = await createChatroom(page);
    const cell = page.locator(
      `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
    );

    // Complete the chatroom through its card menu.
    await page.goto('/app');
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await cell.getByRole('button', { name: 'Chatroom actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
    await expect(
      page.getByText(
        'This chat will be moved to the Completed tab. You can still view its history.'
      )
    ).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
    await expect(cell).toHaveCount(0, { timeout: 15_000 });

    // At 268px the completed card menu holds only Mark as Current, inside the viewport.
    await page.setViewportSize({ width: 268, height: 1000 });
    await page.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await cell.getByRole('button', { name: 'Chatroom actions', exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('menuitem')).toHaveCount(1);
    await expect(page.getByRole('menuitem', { name: 'Mark as Current' })).toBeVisible();
    const menuBox = await menu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(268);
    await expectNoHorizontalScroll(page);

    // Choosing it moves the chatroom back to the Current tab, with no dialog.
    await page.getByRole('menuitem', { name: 'Mark as Current' }).click();
    await expect(cell).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Current', exact: true }).click();
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await expectNoHorizontalScroll(page);
  });

  for (const viewport of APP_LISTING_VIEWPORTS) {
    for (const view of ['grid', 'table'] as const) {
      test(
        `opens preparing, starting and failed listing rows from the ${view} view at ${viewport.name}`,
        { tag: [TAG_MAIN] },
        async ({ authenticatedPage: page }) => {
          const room = await createChatroom(page);
          const ids = await seedChildPages(room);
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const surface = view === 'grid' ? 'card' : 'table';
          for (const [phase, word] of [
            ['preparing', 'Preparing'],
            ['starting', 'Starting'],
            ['failed', 'Failed'],
          ] as const) {
            await page.goto('/app');
            await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
            const group = page.getByTestId('listing-ephemeral-children');
            await expect(group).toBeVisible({ timeout: 15_000 });
            await expect(group).toHaveAttribute('data-surface', surface);
            await group.getByRole('button', { name: `${CHILD_NAMES[phase]}, ${word}` }).click();
            await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${ids[phase]}`));
            await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
              timeout: 15_000,
            });
          }
          await expectNoHorizontalScroll(page);
        }
      );
    }
  }

  for (const viewport of APP_LISTING_VIEWPORTS) {
    for (const view of ['grid', 'table'] as const) {
      test(
        `renders failed cleanup recovery in ${view} view in both themes at ${viewport.name}`,
        { tag: [TAG_MAIN] },
        async ({ authenticatedPage: page }) => {
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const room = await createChatroom(page);
          await seedRecoveryScenario(room);

          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await page.goto('/app');

          const sizes: Record<ListingTheme, { width: number; height: number } | undefined> = {
            light: undefined,
            dark: undefined,
          };
          for (const theme of ['light', 'dark'] as const) {
            await setTheme(page, theme);
            await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
            const group = page.locator(
              `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
            );
            await expect(group).toBeVisible({ timeout: 15_000 });
            await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(1);
            await expect(group.getByTestId('ephemeral-child-row')).toContainText(
              RECOVERY_NAMES.active
            );
            await expect(
              group.locator(
                `[data-testid="ephemeral-child-row"]:has-text("${RECOVERY_NAMES.failedNew}")`
              )
            ).toHaveCount(0);
            const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
            await expect(recovery).toBeVisible();
            await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);
            await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText([
              RECOVERY_NAMES.failedNew,
              RECOVERY_NAMES.failedOld,
            ]);
            const retry = recovery.getByRole('button', {
              name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
            });
            const retryBox = await retry.boundingBox();
            expect(retryBox).not.toBeNull();
            expect(retryBox!.height).toBeGreaterThanOrEqual(44);
            const groupBox = await group.boundingBox();
            expect(groupBox).not.toBeNull();
            expect(retryBox!.x + retryBox!.width).toBeLessThanOrEqual(
              groupBox!.x + groupBox!.width + 0.5
            );
            const box = await recovery.boundingBox();
            expect(box).not.toBeNull();
            sizes[theme] = {
              width: Math.round(box!.width),
              height: Math.round(box!.height),
            };
            await expectNoHorizontalScroll(page);
          }
          expect(sizes.dark).toEqual(sizes.light);
        }
      );
    }
  }

  test(
    'keeps the child name aligned with the parent name column in the table view at 1024px',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 1000 });
      const room = await createChatroom(page);
      await seedSingleReadyChild(room, 'Aligned child');
      await page.goto('/app');
      await waitForAppListingReady(page);
      await page.getByTitle('Table view').click();

      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'table');
      const childName = group
        .locator('[data-testid="ephemeral-child-row"][data-phase="ready"] [role="button"] > span')
        .first();
      const parentName = group
        .locator('xpath=preceding-sibling::*[1]')
        .locator('span.text-xs')
        .first();
      const childBox = await childName.boundingBox();
      const parentBox = await parentName.boundingBox();
      expect(childBox).not.toBeNull();
      expect(parentBox).not.toBeNull();
      expect(Math.abs(childBox!.x - parentBox!.x)).toBeLessThanOrEqual(1);
      await expectNoHorizontalScroll(page);
    }
  );
});
