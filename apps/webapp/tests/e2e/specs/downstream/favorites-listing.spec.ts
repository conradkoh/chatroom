import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom } from '../../support/chatroom-seed';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

const cardSelector = (id: string) => `[data-testid="chatroom-card-cell"][data-chatroom-id="${id}"]`;
const card = (page: Page, id: string) => page.locator(cardSelector(id));
const row = (page: Page, id: string) =>
  page.locator(`[data-testid="chatroom-table-row"][data-chatroom-id="${id}"]`);
// A recency section renders its heading first and the card grid directly after it.
const recencySection = (page: Page, label: string) =>
  page.getByRole('heading', { name: label }).locator('xpath=..');
// The Cmd+K switcher keeps a hidden combobox input with the same placeholder in the
// document, so the listing search input is the one without the combobox role.
const listingSearch = (page: Page) =>
  page.locator('input[placeholder="Search chatrooms..."]:not([role="combobox"])');

test.describe('favorites render once on the /app listing', { tag: [TAG_DOWNSTREAM] }, () => {
  test(
    'a favorite renders only in the Favorites section across tabs, search, and unfavorite',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const room = await createChatroom(page);
      const other = await createChatroom(page);
      await page.goto('/app');
      await expect(page.getByRole('heading', { name: 'Chatrooms', exact: true })).toBeVisible();

      // Favorite the room from its Current-list card.
      await card(page, room.chatroomId).getByTitle('Add to favorites').click();

      const favorites = page.getByTestId('favorites-section');
      await expect(favorites.getByRole('heading', { name: 'Favorites' })).toBeVisible();
      await expect(favorites.locator(`[data-chatroom-id="${room.chatroomId}"]`)).toHaveCount(1);
      await expect(card(page, room.chatroomId)).toHaveCount(1);
      await expect(listingSearch(page)).toBeFocused();
      await expect(card(page, other.chatroomId)).toBeVisible();

      // A reload proves the rule does not depend on local UI state.
      await page.reload();
      await expect(favorites.locator(`[data-chatroom-id="${room.chatroomId}"]`)).toHaveCount(1);
      await expect(card(page, room.chatroomId)).toHaveCount(1);

      // Table view on the Current tab keeps the favorite as a card and drops its row.
      await page.getByTitle('Table view').click();
      await expect(favorites.locator(`[data-chatroom-id="${room.chatroomId}"]`)).toHaveCount(1);
      await expect(row(page, room.chatroomId)).toHaveCount(0);
      await expect(row(page, other.chatroomId)).toHaveCount(1);
      await page.getByTitle('Grid view').click();

      // The Complete tab keeps Favorites and drops the favorite from its grid.
      await page.getByRole('button', { name: 'Complete' }).click();
      await expect(favorites).toBeVisible();
      await expect(favorites.locator(`[data-chatroom-id="${room.chatroomId}"]`)).toHaveCount(1);
      await expect(card(page, room.chatroomId)).toHaveCount(1);
      await expect(card(page, other.chatroomId)).toHaveCount(0);

      // A search keeps Favorites visible and the favorite out of the table.
      await listingSearch(page).fill(room.chatroomId.slice(-6));
      await expect(favorites).toBeVisible();
      await expect(favorites.locator(`[data-chatroom-id="${room.chatroomId}"]`)).toHaveCount(1);
      await expect(page.getByTitle('Table view')).toBeVisible();
      await page.getByTitle('Table view').click();
      await expect(row(page, room.chatroomId)).toHaveCount(0);
      await expect(page.getByText('All matching chatrooms are in Favorites')).toBeVisible();

      // Unfavorite on the Current tab hides empty Favorites and returns the room to
      // its normal section. The seed has no activity status, so the room is idle and
      // its normal section is the Last Day recency bucket, not Active.
      await page.getByTitle('Grid view').click();
      await page.getByRole('button', { name: 'Current' }).click();
      await listingSearch(page).fill('');
      await favorites.getByTitle('Remove from favorites').click();
      await expect(page.getByTestId('favorites-section')).toHaveCount(0);
      await expect(card(page, room.chatroomId)).toHaveCount(1);
      await expect(
        recencySection(page, 'Last Day').locator(cardSelector(room.chatroomId))
      ).toHaveCount(1);
      await expect(page.getByRole('heading', { name: 'Active' })).toHaveCount(0);
      await expect(card(page, other.chatroomId)).toBeVisible();
      await expect(listingSearch(page)).toBeFocused();
    }
  );

  test('the Favorites heading sits directly below the search box at 375 x 667', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/app');
    await card(page, room.chatroomId).getByTitle('Add to favorites').click();

    const heading = page
      .getByTestId('favorites-section')
      .getByRole('heading', { name: 'Favorites' });
    const headingBox = await heading.boundingBox();
    const searchBox = await listingSearch(page).boundingBox();
    expect(headingBox).not.toBeNull();
    expect(searchBox).not.toBeNull();

    const headingLayout = headingBox!;
    const searchLayout = searchBox!;
    // Relative geometry: optional banners above the listing must not change the answer.
    expect(headingLayout.y).toBeGreaterThanOrEqual(searchLayout.y + searchLayout.height);
    expect(headingLayout.y - (searchLayout.y + searchLayout.height)).toBeLessThanOrEqual(48);

    const cardBox = await card(page, room.chatroomId).boundingBox();
    expect(cardBox).not.toBeNull();

    const cardLayout = cardBox!;
    // The card grid follows the heading's mb-3 (12 px) margin.
    expect(
      Math.abs(cardLayout.y - (headingLayout.y + headingLayout.height + 12))
    ).toBeLessThanOrEqual(2);
    expect(Math.abs(cardLayout.height - 48)).toBeLessThanOrEqual(1);
    expect(cardLayout.y + cardLayout.height).toBeLessThan(667);
  });
});
