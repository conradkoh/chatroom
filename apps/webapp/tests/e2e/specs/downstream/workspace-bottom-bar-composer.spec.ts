import { devices, type Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

/** Test-hook globals that emulate the software keyboard (declared in src/hooks/useMobileKeyboard.ts). */
type KeyboardTestWindow = Window & {
  __MOBILE_KEYBOARD_TEST_INSET__?: number;
  __MOBILE_KEYBOARD_TEST_OFFSET_TOP__?: number;
};

const KEYBOARD_INSET_PX = 300;
const WORKING_DIR = '/e2e/workspace-bottom-bar';
const COMPOSER_PLACEHOLDER = 'Type a message...';
/** The explorer split toggle is `hidden md:flex`, so it is only clickable at a desktop width. */
const SPLIT_TOGGLE_VIEWPORT_WIDTH = 800;
/** Wide enough for the split's narrow right panel to keep room for the composer. */
const EXPLORER_SPLIT_VIEWPORT = { width: 500, height: 1000 };

type Geometry = {
  composerBottom: number;
  barTop: number;
  barBottom: number;
  innerHeight: number;
  textareaClientHeight: number;
  textareaScrollHeight: number;
};

async function readGeometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const composer = document.querySelector('[data-main-chat-composer]') as HTMLElement | null;
    const bar = document.querySelector(
      '[data-testid="workspace-bottom-bar"]'
    ) as HTMLElement | null;
    if (!composer || !bar) throw new Error('composer or bottom bar missing');
    const textarea = composer.querySelector('textarea') as HTMLTextAreaElement | null;
    if (!textarea) throw new Error('composer textarea missing');
    const composerRect = composer.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    return {
      composerBottom: composerRect.bottom,
      barTop: barRect.top,
      barBottom: barRect.bottom,
      innerHeight: window.innerHeight,
      textareaClientHeight: textarea.clientHeight,
      textareaScrollHeight: textarea.scrollHeight,
    };
  });
}

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function fillComposer(page: Page, value: string): Promise<void> {
  await page.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(value);
  await settleLayout(page);
}

async function expectBarBelowComposer(page: Page, keyboardInsetPx: number): Promise<void> {
  await expect
    .poll(async () => {
      const geometry = await readGeometry(page);
      return Math.round(geometry.composerBottom - geometry.barTop);
    })
    .toBeLessThanOrEqual(0);

  const geometry = await readGeometry(page);
  const label = JSON.stringify(geometry);
  expect(geometry.barTop, label).toBeGreaterThanOrEqual(geometry.composerBottom - 1);
  if (keyboardInsetPx > 0) {
    expect(geometry.barBottom, label).toBeLessThanOrEqual(
      geometry.innerHeight - keyboardInsetPx + 1
    );
  } else {
    expect(Math.abs(geometry.barTop - geometry.composerBottom), label).toBeLessThanOrEqual(1);
  }
}

async function seedChatroomWithWorkspace(page: Page): Promise<Id<'chatroom_rooms'>> {
  const sessionId: SessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  const machineId = await seedConnectedMachine(client, sessionId, {
    hostname: 'e2e-bottom-bar',
    idPrefix: 'e2e-bar',
  });
  await client.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir: WORKING_DIR,
    hostname: 'e2e-bottom-bar',
    registeredBy: 'e2e-bottom-bar',
  });
  return chatroomId;
}

async function openChatroom(page: Page, initInsetPx: number | null): Promise<void> {
  const chatroomId = await seedChatroomWithWorkspace(page);
  if (initInsetPx !== null) {
    await page.addInitScript((insetPx) => {
      const testWindow = window as KeyboardTestWindow;
      testWindow.__MOBILE_KEYBOARD_TEST_INSET__ = insetPx;
      testWindow.__MOBILE_KEYBOARD_TEST_OFFSET_TOP__ = 0;
    }, initInsetPx);
  }
  await page.goto(`/app/chatroom?id=${chatroomId}`);

  // A room with no messages is in setup mode and opens the setup checklist over the composer.
  // Wait for it strictly, then close it: its backdrop would otherwise intercept composer clicks.
  const dialog = page.getByRole('dialog').first();
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
  if ((await close.count()) > 0) await close.first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expect(page.getByPlaceholder(COMPOSER_PLACEHOLDER)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('workspace-bottom-bar')).toBeVisible({ timeout: 15_000 });
}

test.describe('Workspace bottom bar and chat composer geometry', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe('mobile with a simulated keyboard', () => {
    // Playwright forbids `defaultBrowserType` inside a describe group, so copy only the device
    // fields that matter for layout. The viewport is tall because the test-hook keyboard inset
    // does not shrink visualViewport.height: the composer's 50%-of-viewport autosize cap must still
    // leave room for a capped composer, the 300px inset and the bar on a short phone.
    test.use({
      userAgent: devices['iPhone 14'].userAgent,
      deviceScaleFactor: devices['iPhone 14'].deviceScaleFactor,
      isMobile: devices['iPhone 14'].isMobile,
      hasTouch: devices['iPhone 14'].hasTouch,
      viewport: { width: 390, height: 1000 },
    });

    test('bar stays below the composer and above the keyboard at every draft length', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      await openChatroom(page, KEYBOARD_INSET_PX);

      const composer = page.getByPlaceholder(COMPOSER_PLACEHOLDER);
      await composer.click();
      await expect(composer).toBeFocused();
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await fillComposer(page, 'One line.');
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await fillComposer(
        page,
        'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.'
      );
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await fillComposer(
        page,
        Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join('\n')
      );
      await expect
        .poll(async () => {
          const geometry = await readGeometry(page);
          return geometry.textareaScrollHeight > geometry.textareaClientHeight;
        })
        .toBe(true);
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await fillComposer(page, 'Short again.');
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      // Keyboard closes: no reservation, the bar sits directly below the composer.
      await page.evaluate(() => {
        (window as KeyboardTestWindow).__MOBILE_KEYBOARD_TEST_INSET__ = 0;
        window.dispatchEvent(new Event('resize'));
      });
      await settleLayout(page);
      await expectBarBelowComposer(page, 0);
    });

    test('bar stays below the composer in the explorer-split messages panel', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      await openChatroom(page, KEYBOARD_INSET_PX);

      await page
        .getByTestId('activity-bar')
        .getByRole('button', { name: 'Explorer', exact: true })
        .click();

      // The split toggle is desktop-only. Widen to reveal it, enable the split, then return to a
      // mobile width so the keyboard lift stays active; the persisted split flag keeps it open.
      await page.setViewportSize({ width: SPLIT_TOGGLE_VIEWPORT_WIDTH, height: 1000 });
      const splitToggle = page.getByTitle('Show messages panel');
      await expect(splitToggle).toBeVisible({ timeout: 15_000 });
      await splitToggle.click();
      await expect(page.getByTestId('right-split-panel')).toBeVisible({ timeout: 15_000 });
      await page.setViewportSize(EXPLORER_SPLIT_VIEWPORT);

      const split = page.getByTestId('right-split-panel');
      await expect(split).toBeVisible({ timeout: 15_000 });
      const composer = split.getByPlaceholder(COMPOSER_PLACEHOLDER);
      await expect(composer).toBeVisible({ timeout: 15_000 });
      await composer.click();
      await expect(composer).toBeFocused();

      // The dashboard root owns the reservation; prove it is applied before measuring.
      // Scope to the root that contains the bar: the sidebar also carries `.chatroom-root`.
      const dashboardRoot = page
        .locator('.chatroom-root')
        .filter({ has: page.getByTestId('workspace-bottom-bar') });
      await expect
        .poll(() => dashboardRoot.evaluate((el) => (el as HTMLElement).style.paddingBottom))
        .toBe(`${KEYBOARD_INSET_PX}px`);

      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await composer.fill('One line.');
      await settleLayout(page);
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);

      await composer.fill(
        'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.'
      );
      await settleLayout(page);
      await expectBarBelowComposer(page, KEYBOARD_INSET_PX);
    });
  });

  test.describe('desktop without a keyboard', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('bar sits directly below the composer with no overlap or gap', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      await openChatroom(page, null);

      await page.getByPlaceholder(COMPOSER_PLACEHOLDER).click();
      await fillComposer(page, 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.');
      await expectBarBelowComposer(page, 0);
    });
  });
});
