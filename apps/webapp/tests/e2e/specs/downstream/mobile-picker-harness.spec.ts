import { expect, test, devices, type Locator, type Page } from '@playwright/test';

import { TAG_DOWNSTREAM } from '../../support/tags';

const HARNESS_PATH = '/dev/mobile-picker-harness';

/** Playwright fill() does not reliably fire React onChange on controlled range inputs. */
async function setHarnessRangeInput(
  page: Page,
  testId: string,
  valuePx: number,
  label: string
): Promise<void> {
  await expect(page.getByTestId('keyboard-controls')).toBeVisible();
  await page.getByTestId(testId).evaluate((el, value) => {
    const input = el as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, valuePx);
  await expect.poll(async () => page.getByText(`${label}: ${valuePx}px`).isVisible()).toBe(true);
}

async function setHarnessKeyboardInset(page: Page, insetPx: number): Promise<void> {
  await setHarnessRangeInput(page, 'keyboard-inset-slider', insetPx, 'Keyboard inset');
}

async function setHarnessViewportOffsetTop(page: Page, offsetTopPx: number): Promise<void> {
  await setHarnessRangeInput(
    page,
    'viewport-offset-top-slider',
    offsetTopPx,
    'Viewport offset top'
  );
}

/** ResponsivePickerShell renders trigger-only until client hydration; clicks are no-ops before then. */
async function waitForHarnessMobilePickersHydrated(page: Page): Promise<void> {
  await expect(
    page.locator('[data-testid="open-flat-picker"][data-slot="drawer-trigger"]')
  ).toBeAttached();
  await expect(
    page.locator('[data-testid="open-filter-picker"][data-slot="drawer-trigger"]')
  ).toBeAttached();
  await expect(
    page.locator('[data-testid="open-standing-instructions-bar"][data-slot="drawer-trigger"]')
  ).toBeAttached();
}

/**
 * Drawer and popover surfaces animate in (the drawer popup transitions its transform for 450ms,
 * the popover zooms/fades in). Interacting while the surface is still moving is the race that
 * blocked the Model Visibility drawer, so settle every animation in its subtree first.
 * Only `finished` counts as settled: filtering on `running` alone let the wait pass for any other
 * unfinished state.
 */
async function waitForOverlaySettled(surface: Locator): Promise<void> {
  await expect(surface).toBeVisible();
  await expect
    .poll(() =>
      surface.evaluate(
        (el) =>
          el
            .getAnimations({ subtree: true })
            .filter((animation) => animation.playState !== 'finished').length
      )
    )
    .toBe(0);
}

/** Opens a harness picker trigger and waits for its drawer to finish animating in. */
async function openHarnessDrawer(page: Page, triggerTestId: string): Promise<void> {
  await page.getByTestId(triggerTestId).click();
  await waitForOverlaySettled(page.locator('[data-slot="drawer-popup"]'));
}

test.use({ ...devices['iPhone 14'] });
test.describe('Mobile picker harness', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(async ({ page }) => {
    await page.goto(HARNESS_PATH);
    await expect(page.getByRole('heading', { name: 'Mobile Picker Harness' })).toBeVisible();
    await expect(page.getByTestId('keyboard-controls')).toBeVisible();
    await waitForHarnessMobilePickersHydrated(page);
  });

  test('flat picker opens drawer on mobile viewport', async ({ page }) => {
    await openHarnessDrawer(page, 'open-flat-picker');
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
  });

  test('search input is focusable by click in drawer on mobile', async ({ page }) => {
    await openHarnessDrawer(page, 'open-flat-picker');
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
    const searchInput = page.getByPlaceholder('Search models…');
    await searchInput.click();
    await expect(searchInput).toBeFocused();
    await searchInput.fill('test');
    await expect(searchInput).toHaveValue('test');
  });

  test('drawer applies safe-area inline padding when keyboard closed', async ({ page }) => {
    await openHarnessDrawer(page, 'open-flat-picker');
    const drawer = page.locator('[data-slot="drawer-content"]');
    await expect(drawer).toBeVisible();

    const style = await drawer.evaluate((el) => ({
      paddingLeft: el.style.paddingLeft,
      paddingRight: el.style.paddingRight,
      paddingBottom: el.style.paddingBottom,
      maxHeight: el.style.maxHeight,
    }));

    expect(style.paddingLeft).toContain('safe-area-inset-left');
    expect(style.paddingRight).toContain('safe-area-inset-right');
    expect(style.paddingBottom).toContain('safe-area-inset-bottom');
    expect(style.maxHeight).toBe('');
  });

  test('last option is horizontally inside drawer bounds when keyboard closed', async ({
    page,
  }) => {
    await openHarnessDrawer(page, 'open-flat-picker');
    await expect(page.getByTestId('picker-last-option')).toBeVisible();

    const visible = await page.evaluate(() => {
      const drawer = document.querySelector('[data-slot="drawer-content"]') as HTMLElement | null;
      const last = document.querySelector(
        '[data-testid="picker-last-option"]'
      ) as HTMLElement | null;
      if (!drawer || !last) return false;
      const d = drawer.getBoundingClientRect();
      const l = last.getBoundingClientRect();
      return l.left >= d.left - 1 && l.right <= d.right + 1;
    });

    expect(visible).toBe(true);
  });

  test('simulated keyboard inset sets maxHeight and keeps scroll body usable', async ({ page }) => {
    await setHarnessKeyboardInset(page, 300);
    await openHarnessDrawer(page, 'open-flat-picker');
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();

    const drawer = page.locator('[data-slot="drawer-content"]');
    const popup = page.locator('[data-slot="drawer-popup"]');
    await expect.poll(async () => popup.evaluate((el) => el.style.top)).not.toBe('');
    await expect.poll(async () => popup.evaluate((el) => el.style.bottom)).toBe('auto');
    await expect.poll(async () => popup.evaluate((el) => el.style.maxHeight)).toContain('300px');
    const style = await drawer.evaluate((el) => ({
      paddingBottom: el.style.paddingBottom,
    }));

    expect(style.paddingBottom).toContain('safe-area-inset-bottom');

    await expect
      .poll(async () =>
        drawer.evaluate((el) => {
          const body = el.querySelector('[data-picker-scroll-body]') as HTMLElement | null;
          return body?.clientHeight ?? 0;
        })
      )
      .toBeGreaterThan(0);

    const scrollMetrics = await drawer.evaluate((el) => {
      const body = el.querySelector('[data-picker-scroll-body]') as HTMLElement | null;
      return {
        clientHeight: body?.clientHeight ?? 0,
        scrollHeight: body?.scrollHeight ?? 0,
      };
    });
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);

    await page.getByPlaceholder('Search models…').focus();
    await page.getByTestId('drawer-metrics').waitFor();

    const metricsText = await page.getByTestId('drawer-metrics').textContent();
    expect(metricsText).toContain('"scrollBodyScrollHeight"');
  });

  test('nested FixedModal picker search focuses after tap', async ({ page }) => {
    await page.getByTestId('open-nested-modal').click();
    await waitForOverlaySettled(page.locator('[data-slot="fixed-modal-content"]'));
    await openHarnessDrawer(page, 'open-nested-picker');
    const search = page.getByPlaceholder('Search harnesses…');
    await search.click();
    await expect(search).toBeFocused();
    await search.fill('Claude');
    await expect(search).toHaveValue('Claude');
  });

  test('standing instructions bar opens drawer on mobile', async ({ page }) => {
    await openHarnessDrawer(page, 'open-standing-instructions-bar');
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
    await expect(page.getByRole('option', { name: 'Edit' })).toBeVisible();
  });

  test('filter panel picker uses scroll body inside drawer', async ({ page }) => {
    await openHarnessDrawer(page, 'open-filter-picker');
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
    await expect(page.locator('[data-picker-scroll-body]')).toBeVisible();
    await expect(page.getByText('Reset All')).toBeVisible();
  });

  test('filter picker hides chrome and keeps filtered rows visible with keyboard inset', async ({
    page,
  }) => {
    await setHarnessKeyboardInset(page, 300);
    await openHarnessDrawer(page, 'open-filter-picker');
    const drawer = page.locator('[data-slot="drawer-content"]');
    await expect(drawer).toBeVisible();
    // Wait for harness keyboard inset + picker keyboard-open state (chrome hides asynchronously).
    await expect(drawer.getByText('Reset All')).not.toBeVisible({ timeout: 10_000 });
    const search = page.getByPlaceholder('Search models...');
    await expect(search).toBeVisible();
    await search.fill('model-01');
    await expect(page.getByText('provider/model-01')).toBeVisible();
    await expect(page.getByText('provider/model-02')).toHaveCount(0);
    await expect
      .poll(async () =>
        drawer.evaluate(
          (el) =>
            (el.querySelector('[data-picker-scroll-body]') as HTMLElement | null)?.clientHeight ?? 0
        )
      )
      .toBeGreaterThan(0);
  });

  const barTransform = (page: Page) =>
    page.getByTestId('workspace-bottom-bar').evaluate((el) => (el as HTMLElement).style.transform);
  const barPaddingBottom = (page: Page) =>
    page
      .getByTestId('workspace-bottom-bar')
      .evaluate((el) => (el as HTMLElement).style.paddingBottom);

  test('bottom bar keeps bottom inset with composer focused and no keyboard', async ({ page }) => {
    await page.getByTestId('bar-harness-composer').focus();
    const bar = page.getByTestId('workspace-bottom-bar');
    await expect(bar).toHaveAttribute('data-bottom-inset', 'present');
    await expect.poll(() => barPaddingBottom(page)).toContain('safe-area-inset-bottom');
    await expect.poll(() => barTransform(page)).toBe('');
  });

  test('bottom bar suppresses inset and leaves the keyboard lift to the layout', async ({
    page,
  }) => {
    await setHarnessKeyboardInset(page, 300);
    await page.getByTestId('bar-harness-composer').focus();
    await expect(page.getByTestId('workspace-bottom-bar')).toHaveAttribute(
      'data-bottom-inset',
      'suppressed'
    );
    await expect.poll(() => barPaddingBottom(page)).toBe('');
    await expect.poll(() => barTransform(page)).toBe('');
  });

  test('bottom bar suppresses inset without lifting under iOS-style viewport offset', async ({
    page,
  }) => {
    await setHarnessViewportOffsetTop(page, 240);
    await page.getByTestId('bar-harness-composer').focus();
    await expect(page.getByTestId('workspace-bottom-bar')).toHaveAttribute(
      'data-bottom-inset',
      'suppressed'
    );
    await expect.poll(() => barPaddingBottom(page)).toBe('');
    await expect.poll(() => barTransform(page)).toBe('');
  });

  test('first tap on the bottom bar registers without moving focus or the bar', async ({
    page,
  }) => {
    await setHarnessKeyboardInset(page, 300);
    const composer = page.getByTestId('bar-harness-composer');
    await composer.focus();
    await expect
      .poll(() =>
        page
          .getByTestId('bar-harness-chatroom-root')
          .evaluate((el) => (el as HTMLElement).style.paddingBottom)
      )
      .toBe('300px');
    const button = page.getByTestId('bar-harness-button');
    await button.scrollIntoViewIfNeeded();
    const barBefore = await page.getByTestId('workspace-bottom-bar').boundingBox();
    await button.tap();
    await expect(page.getByTestId('bar-harness-taps')).toHaveText('1');
    await expect(composer).toBeFocused();
    expect(await page.getByTestId('workspace-bottom-bar').boundingBox()).toEqual(barBefore);
  });

  test('bottom bar stays in flow below the composer while the keyboard lift is active', async ({
    page,
  }) => {
    await setHarnessKeyboardInset(page, 300);
    const composer = page.getByTestId('bar-harness-composer');
    await composer.scrollIntoViewIfNeeded();
    await composer.focus();
    const root = page.getByTestId('bar-harness-chatroom-root');
    await expect
      .poll(() => root.evaluate((el) => (el as HTMLElement).style.paddingBottom))
      .toBe('300px');
    await expect.poll(() => barTransform(page)).toBe('');

    const geometry = await page.evaluate(() => {
      const composerRoot = document.querySelector(
        '[data-main-chat-composer]'
      ) as HTMLElement | null;
      const bar = document.querySelector(
        '[data-testid="workspace-bottom-bar"]'
      ) as HTMLElement | null;
      const harnessRoot = document.querySelector(
        '[data-testid="bar-harness-chatroom-root"]'
      ) as HTMLElement | null;
      if (!composerRoot || !bar || !harnessRoot) throw new Error('missing harness geometry nodes');
      const c = composerRoot.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const r = harnessRoot.getBoundingClientRect();
      return {
        composerBottom: c.bottom,
        barTop: b.top,
        barBottom: b.bottom,
        rootBottom: r.bottom,
      };
    });

    // No overlap: the bar's top is at (or below) the composer's bottom.
    expect(geometry.barTop).toBeGreaterThanOrEqual(geometry.composerBottom - 0.5);
    // Directly below: the bar does not float away from the composer.
    expect(geometry.barTop).toBeLessThanOrEqual(geometry.composerBottom + 0.5);
    // The bar content sits above the reserved keyboard strip.
    expect(geometry.barBottom).toBeLessThanOrEqual(geometry.rootBottom - 300 + 0.5);
  });

  test('bottom bar stays suppressed after composer blur while keyboard still covers it', async ({
    page,
  }) => {
    await setHarnessKeyboardInset(page, 300);
    const composer = page.getByTestId('bar-harness-composer');
    await composer.focus();
    await composer.blur();
    await expect(page.getByTestId('workspace-bottom-bar')).toHaveAttribute(
      'data-bottom-inset',
      'suppressed'
    );
    await expect.poll(() => barTransform(page)).toBe('');
    await setHarnessKeyboardInset(page, 0);
    await expect(page.getByTestId('workspace-bottom-bar')).toHaveAttribute(
      'data-bottom-inset',
      'present'
    );
  });
});
