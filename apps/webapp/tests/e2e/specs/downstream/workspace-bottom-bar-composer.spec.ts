import { devices, type Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom } from '../../support/chatroom-seed';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { seedConnectedMachine } from '../../support/wizard-seed';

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
/** The spacer only pushes the status right at the `lg` breakpoint (1024px) and wider. */
const LEFT_PACKED_STATUS_WIDTHS = [640, 667, 844];
const RIGHT_ALIGNED_STATUS_WIDTHS = [1024, 1280];
const STATUS_VIEWPORT_HEIGHT = 800;
const STATUS_BRANCH = 'feat/landscape';
const STATUS_REMOTE_URL = 'git@github.com:acme/app.git';
/**
 * Gap from the selector right edge to the branch trigger while the spacer is hidden.
 * A compiled-Tailwind harness measured 90px at 640/667/844px; the old spacer gave 240px at 844px.
 */
const LEFT_PACKED_GAP_MAX_PX = 140;
/**
 * Gap from the selector right edge to the branch trigger while the spacer pushes right.
 * A compiled-Tailwind harness measured 420px at 1024px and 676px at 1280px.
 */
const RIGHT_ALIGNED_GAP_MIN_PX = 200;
/**
 * Gap from the diff stat right edge to the bar right edge while the spacer pushes right.
 * A compiled-Tailwind harness measured 24px at 1024px and 1280px.
 */
const RIGHT_ALIGNED_GUTTER_MAX_PX = 40;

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

async function seedChatroomWithWorkspace(
  page: Page,
  gitBranch?: string
): Promise<Id<'chatroom_rooms'>> {
  const { client, sessionId, chatroomId } = await createChatroom(page);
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
  if (gitBranch) {
    await client.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId,
      machineId,
      workingDir: WORKING_DIR,
      unit: { kind: 'head', status: 'available', branch: gitBranch },
    });
    await client.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId,
      machineId,
      workingDir: WORKING_DIR,
      unit: {
        kind: 'worktree',
        isDirty: true,
        diffStat: { filesChanged: 2, insertions: 12, deletions: 3 },
      },
    });
    await client.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId,
      machineId,
      workingDir: WORKING_DIR,
      unit: {
        kind: 'remotes',
        remotes: [{ name: 'origin', url: STATUS_REMOTE_URL }],
      },
    });
  }
  return chatroomId;
}

async function openChatroom(
  page: Page,
  initInsetPx: number | null,
  gitBranch?: string
): Promise<void> {
  const chatroomId = await seedChatroomWithWorkspace(page, gitBranch);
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

type StatusAlignment = {
  /** Gap from the selector right edge to the branch trigger. */
  branchGapPx: number;
  /** Gap from the diff stat right edge to the bar right edge. */
  rightGutterPx: number;
};

async function readStatusAlignment(page: Page, branch: string): Promise<StatusAlignment> {
  const bar = page.getByTestId('workspace-bottom-bar');
  const status = page.getByTestId('workspace-status-content');
  const [barBox, selectorBox, branchBox, diffBox] = await Promise.all([
    bar.boundingBox(),
    bar.getByTitle(WORKING_DIR).boundingBox(),
    status.getByTitle(branch).boundingBox(),
    status.getByTitle('Open workspace details').boundingBox(),
  ]);
  if (!barBox || !selectorBox || !branchBox || !diffBox) {
    throw new Error('bottom bar status geometry missing');
  }
  const selectorRight = selectorBox.x + selectorBox.width;
  return {
    branchGapPx: branchBox.x - selectorRight,
    rightGutterPx: barBox.x + barBox.width - (diffBox.x + diffBox.width),
  };
}

test.describe('Workspace bottom bar and chat composer geometry', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe('status alignment across widths', () => {
    test('packs status left below desktop width and keeps it right-aligned at desktop width', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      await openChatroom(page, null, STATUS_BRANCH);
      const status = page.getByTestId('workspace-status-content');
      const spacer = status.getByTestId('workspace-status-spacer');
      await expect(status.getByTitle(STATUS_BRANCH)).toBeVisible({ timeout: 15_000 });

      for (const width of LEFT_PACKED_STATUS_WIDTHS) {
        await page.setViewportSize({ width, height: STATUS_VIEWPORT_HEIGHT });
        await expect(spacer).toBeHidden();
        await expect
          .poll(async () =>
            Math.round((await readStatusAlignment(page, STATUS_BRANCH)).branchGapPx)
          )
          .toBeLessThanOrEqual(LEFT_PACKED_GAP_MAX_PX);
      }

      for (const width of RIGHT_ALIGNED_STATUS_WIDTHS) {
        await page.setViewportSize({ width, height: STATUS_VIEWPORT_HEIGHT });
        await expect(spacer).toBeVisible();
        await expect
          .poll(async () =>
            Math.round((await readStatusAlignment(page, STATUS_BRANCH)).rightGutterPx)
          )
          .toBeLessThanOrEqual(RIGHT_ALIGNED_GUTTER_MAX_PX);
        await expect
          .poll(async () =>
            Math.round((await readStatusAlignment(page, STATUS_BRANCH)).branchGapPx)
          )
          .toBeGreaterThanOrEqual(RIGHT_ALIGNED_GAP_MIN_PX);
      }
    });
  });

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
