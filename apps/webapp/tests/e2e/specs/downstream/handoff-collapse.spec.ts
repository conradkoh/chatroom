import { expect, test, type Locator, type Page } from '@playwright/test';

import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

/** Fixture literals: exactly 64 characters is the longest harness segment the normalizer keeps. */
const LONG_HARNESS = 'harness-'.repeat(8);
const LONG_MODEL = 'claude-sonnet-5-5-long-model-name';

/**
 * Reads a locator's bounding box with retries. The root layout re-mounts shortly after
 * `load`, so a one-shot read can hit a detached node (null) or a pre-mount layout.
 * `assert` runs inside the retry so geometry checks settle together with the read.
 */
async function readBox(locator: Locator, assert: (box: Box) => void = () => {}): Promise<Box> {
  const read: { box: Box | null } = { box: null };
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, 'element should be laid out').not.toBeNull();
    assert(box!);
    read.box = box;
  }).toPass({ timeout: 5_000 });
  if (!read.box) throw new Error('readBox: no bounding box after retries');
  return read.box;
}

/**
 * The page server-renders its triggers and hydrates after `load`; a click before hydration hits a
 * button with no onClick and the dialog never opens (CI failure in the tall-handoff test at 298).
 * The page sets `data-ready` once its hydration render has committed.
 */
async function waitForHandoffPageReady(page: Page): Promise<void> {
  await expect(page.getByTestId('timeline-handoff-collapse-harness')).toHaveAttribute(
    'data-ready',
    'true'
  );
}

type FocusZone = { zone: 'inside' | 'guard' | 'escaped'; stop: string };

/**
 * Where focus sits right now relative to the details dialog. 'guard' is Base UI's
 * visually hidden focus guard: the trap moves focus off it on the next animation frame,
 * so it is a transient, sanctioned state. 'escaped' is any other element and is a real
 * trap failure.
 */
const readFocusZone = (page: Page): Promise<FocusZone> =>
  page.evaluate((): FocusZone => {
    const popup = document.querySelector('[data-testid="timeline-handoff-dialog"]');
    const active = document.activeElement as HTMLElement | null;
    if (!popup || !active) return { zone: 'escaped', stop: 'no popup or no focused element' };
    if (popup.contains(active)) {
      const stop = [
        active.tagName,
        active.getAttribute('data-testid'),
        active.getAttribute('aria-label'),
        active.textContent?.trim().slice(0, 24),
      ]
        .filter(Boolean)
        .join(' ');
      return { zone: 'inside', stop };
    }
    if (active.hasAttribute('data-base-ui-focus-guard')) return { zone: 'guard', stop: 'guard' };
    return { zone: 'escaped', stop: active.tagName };
  });

test.describe('Timeline handoff collapse', { tag: [TAG_DOWNSTREAM] }, () => {
  // The fixtures render a fixed 15th November 2023 date; pin the browser timezone so
  // the assertion does not depend on the CI host.
  // Reduced motion is the spec default: the dialog has no animation, so geometry reads
  // need no animation wait. The motion path is covered in the nested describe below.
  // `contextOptions` carries the emulation: Playwright 1.62 has no top-level
  // `reducedMotion` test option.
  test.use({ timezoneId: 'UTC', contextOptions: { reducedMotion: 'reduce' } });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/test/timeline-handoff-collapse');
    await waitForHandoffPageReady(page);
  });

  const triggerFor = (page: Page, fixtureId: string) =>
    page.getByTestId(fixtureId).getByTestId('timeline-handoff-trigger');

  const rightEdge = (box: Box) => box.x + box.width;

  test(
    'collapses agent-to-agent handoffs to a compact summary bar',
    { tag: [TAG_MAIN] },
    async ({ page }) => {
      const fixture = page.getByTestId('collapse-normal');
      const row = fixture.getByTestId('timeline-team-message');
      const trigger = fixture.getByTestId('timeline-handoff-trigger');

      await expect(row).toBeVisible();
      await readBox(row, (box) => expect(box.height).toBeLessThanOrEqual(96));

      // A dialog trigger, not a disclosure: no toggle state, no controlled region.
      await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
      await expect(trigger).not.toHaveAttribute('aria-expanded');
      await expect(trigger).not.toHaveAttribute('data-state');
      await expect(fixture.getByTestId('timeline-message-footer')).toHaveCount(0);
      await expect(fixture.locator('.prose')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(trigger).toContainText('15th November 2023');
    }
  );

  test('keeps the row layout and scroll position stable while the dialog is open', async ({
    page,
  }) => {
    const row = page.getByTestId('collapse-normal').getByTestId('timeline-team-message');
    const belowRow = page.getByTestId('collapse-empty').getByTestId('timeline-team-message');
    const trigger = triggerFor(page, 'collapse-normal');

    const rowBox = await readBox(row);
    const belowBox = await readBox(belowRow);
    const scrollTop = await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);

    const assertLayoutStable = async () => {
      await readBox(row, (box) => {
        expect(Math.abs(box.y - rowBox.y)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(box.height - rowBox.height)).toBeLessThanOrEqual(0.5);
      });
      await readBox(belowRow, (box) => {
        expect(Math.abs(box.y - belowBox.y)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(box.height - belowBox.height)).toBeLessThanOrEqual(0.5);
      });
      expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(scrollTop);
    };

    await trigger.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('timeline-handoff-dialog-body')).toBeFocused();
    await assertLayoutStable();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await assertLayoutStable();

    await trigger.focus();
    await page.keyboard.press(' ');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('timeline-handoff-dialog-body')).toBeFocused();
    await assertLayoutStable();
  });

  test('keeps the inner feed scroller, the row and the row below still while the dialog opens and closes', async ({
    page,
  }) => {
    const feed = page.getByTestId('collapse-feed-scroller');
    const row = page.getByTestId('collapse-feed-row').getByTestId('timeline-team-message');
    const belowRow = page.getByTestId('collapse-feed-below').getByTestId('timeline-team-message');
    const trigger = page.getByTestId('collapse-feed-row').getByTestId('timeline-handoff-trigger');

    // Real overflow: the feed is taller than its scroll container, so a scroll would be observable.
    // Polled: on a cold dev compile the page can be laid out before the stylesheet lands.
    await expect.poll(() => feed.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Park the feed mid-scroll so the check is not trivially at rest at scrollTop 0.
    await feed.evaluate((el) => {
      el.scrollTop = 400;
    });
    await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(400);

    // Focus before the baseline so any focus-driven scroll is not counted as a dialog effect.
    await trigger.focus();
    const feedScrollTop = await feed.evaluate((el) => el.scrollTop);
    const rowBox = await readBox(row);
    const belowBox = await readBox(belowRow);

    const assertFeedStable = async () => {
      await readBox(row, (box) => {
        expect(Math.abs(box.y - rowBox.y)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(box.height - rowBox.height)).toBeLessThanOrEqual(0.5);
      });
      await readBox(belowRow, (box) => {
        expect(Math.abs(box.y - belowBox.y)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(box.height - belowBox.height)).toBeLessThanOrEqual(0.5);
      });
      expect(await feed.evaluate((el) => el.scrollTop)).toBe(feedScrollTop);
    };

    // Open with a mouse click, the path most readers use.
    await trigger.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await assertFeedStable();

    await page.getByTestId('timeline-handoff-dialog-close').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await assertFeedStable();

    // Reopen with the keyboard; the feed must stay still on that path too.
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await assertFeedStable();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await assertFeedStable();
  });

  test(
    'closes the dialog from the header button, Escape and the backdrop',
    { tag: [TAG_MAIN] },
    async ({ page }) => {
      const trigger = triggerFor(page, 'collapse-normal');

      const open = async () => {
        await trigger.click();
        await expect(page.getByRole('dialog')).toBeVisible();
      };
      const expectClosed = async () => {
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByTestId('timeline-handoff-dialog-body')).toHaveCount(0);
        await expect(trigger).toBeFocused();
      };

      await open();
      await page.getByTestId('timeline-handoff-dialog-close').click();
      await expectClosed();

      await open();
      await page.keyboard.press('Escape');
      await expectClosed();

      await open();
      await page.mouse.click(4, 4);
      await expectClosed();
    }
  );

  test('suppresses the dialog enter and exit animation under reduced motion', async ({ page }) => {
    await triggerFor(page, 'collapse-normal').click();

    const popup = page.getByTestId('timeline-handoff-dialog');
    await expect(popup).toBeVisible();
    // Popup only: the backdrop fade is a documented residual of the shared primitive.
    await expect(popup).toHaveCSS('animation-name', 'none');
    expect(await popup.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('traps Tab focus inside the dialog', async ({ page }) => {
    await triggerFor(page, 'collapse-normal').click();
    await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();

    const stops = new Set<string>();
    for (let press = 1; press <= 25; press += 1) {
      await page.keyboard.press('Tab');
      // Settle before the next press. A press that lands on the guard is bounced back
      // inside one animation frame; a second Tab sent before that frame would leave the
      // guard and read as an escape. Polling retries until focus is inside or the
      // default expect timeout runs out, so a persistent escape still fails here.
      await expect
        .poll(() => readFocusZone(page), { message: `focus after Tab press ${press}` })
        .toMatchObject({ zone: 'inside' });
      stops.add((await readFocusZone(page)).stop);
    }
    // The loop must cycle through the dialog's tab stops, not pin focus on one element.
    expect(stops.size).toBeGreaterThanOrEqual(3);
  });

  test('sizes the dialog to the viewport and pins header and footer', async ({ page }) => {
    const trigger = triggerFor(page, 'collapse-normal');

    await trigger.click();
    const popup = page.getByTestId('timeline-handoff-dialog');
    await expect(popup).toBeVisible();

    // Desktop 1280x800: max-w-3xl (768px) and max-h 80vh (640px).
    await readBox(popup, (box) => {
      expect(box.width).toBeLessThanOrEqual(768);
      expect(box.height).toBeLessThanOrEqual(640);
    });
    await expect(popup).toHaveCSS('display', 'flex');
    await expect(popup).toHaveCSS('padding', '0px');
    await expect(page.getByTestId('timeline-handoff-dialog-body')).toBeVisible();
    await expect(popup.getByTestId('timeline-message-footer')).toBeVisible();

    // Mobile 375x667: width minus 1rem, max-h 85dvh (567px).
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 667 });
    await trigger.click();
    await expect(popup).toBeVisible();

    await readBox(popup, (box) => {
      expect(box.width).toBeGreaterThanOrEqual(359);
      expect(box.height).toBeLessThanOrEqual(567);
    });
    await expect(popup).toHaveCSS('display', 'flex');
    await expect(popup).toHaveCSS('padding', '0px');
    await expect(page.getByTestId('timeline-handoff-dialog-body')).toBeVisible();
    await expect(popup.getByTestId('timeline-message-footer')).toBeVisible();
  });

  test('contains a tall handoff with a scrolling body', { tag: [TAG_MAIN] }, async ({ page }) => {
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 1280, height: 800 },
    ]) {
      await test.step(`${viewport.width}px`, async () => {
        await page.setViewportSize(viewport);
        await triggerFor(page, 'collapse-tall').click();

        const dialog = page.getByRole('dialog');
        const body = page.getByTestId('timeline-handoff-dialog-body');
        const header = page.getByTestId('timeline-handoff-dialog-header');
        const footer = dialog.getByTestId('timeline-message-footer');

        await expect(body).toBeVisible();
        expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

        const footerBox = await readBox(footer);
        const headerBox = await readBox(header);

        await body.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

        // Pinned chrome: scrolling the body must not move the header or the footer.
        await readBox(footer, (box) =>
          expect(Math.abs(box.y - footerBox.y)).toBeLessThanOrEqual(1)
        );
        await readBox(header, (box) =>
          expect(Math.abs(box.y - headerBox.y)).toBeLessThanOrEqual(1)
        );

        // No horizontal scroll on the dialog body itself.
        expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

        // The table scrolls inside its own overflow container instead.
        const tableScroll = await body.evaluate((el) => {
          const table = el.querySelector('table');
          if (!table) return { found: false, scrolls: false };
          let node: HTMLElement | null = table;
          while (node && node !== el) {
            if (getComputedStyle(node).overflowX === 'auto') {
              return { found: true, scrolls: node.scrollWidth > node.clientWidth };
            }
            node = node.parentElement;
          }
          return { found: false, scrolls: false };
        });
        expect(tableScroll.found).toBe(true);
        expect(tableScroll.scrolls).toBe(true);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      });
    }
  });

  test.describe('dialog footer', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    test(
      'shows footer actions, duration and full timestamp, and copies without a toast',
      { tag: [TAG_MAIN] },
      async ({ page }) => {
        await triggerFor(page, 'collapse-long-duration').click();

        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        const footer = dialog.getByTestId('timeline-message-footer');

        const copyButton = footer.getByTitle('Copy as markdown');
        await expect(copyButton).toBeVisible();
        await expect(footer.getByTitle('Add to context')).toBeVisible();
        await expect(footer.getByTitle('Download message')).toBeVisible();

        await expect(footer.getByTestId('timeline-handoff-duration')).toHaveText('1h 5m');
        await expect(footer).toContainText('15th November 2023');
        await expect(footer).toContainText('12:14pm');

        await copyButton.click();
        await expect(copyButton.locator('svg.lucide-check')).toBeVisible();
        // Copy feedback is the inline check icon only.
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
        await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toHaveCount(0);
      }
    );
  });

  test('keeps empty and code-only handoffs readable in the dialog', async ({ page }) => {
    const emptyTrigger = triggerFor(page, 'collapse-empty');
    await expect(emptyTrigger).toContainText('Show full handoff');
    await emptyTrigger.click();
    await expect(page.getByTestId('timeline-handoff-dialog-empty')).toHaveText(
      'No text content in this handoff.'
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const codeFixture = page.getByTestId('collapse-code');
    await expect(codeFixture.getByTestId('timeline-handoff-preview')).toHaveText('(code block)');
    await triggerFor(page, 'collapse-code').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('pre')).toContainText('const a = 1;');
  });

  test('clamps a long preview on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });

    const longFixture = page.getByTestId('collapse-long');
    const preview = longFixture.getByTestId('timeline-handoff-preview');
    const trigger = longFixture.getByTestId('timeline-handoff-trigger');

    await expect(preview).toBeVisible();
    await readBox(preview, (box) => expect(box.height).toBeLessThanOrEqual(41));
    expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    const normalTrigger = page
      .getByTestId('collapse-normal')
      .getByTestId('timeline-handoff-trigger');
    await expect(normalTrigger.getByTestId('timeline-handoff-duration')).toBeVisible();
    await expect(normalTrigger.getByTestId('timeline-handoff-duration')).toHaveText('4m 12s');
    await expect(normalTrigger.getByTestId('timeline-handoff-timestamp')).toHaveText(
      '15th November 2023, 12:14pm'
    );
  });

  test(`stacks the timestamp and duration on their own row below the content`, async ({ page }) => {
    for (const width of [375, 320]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });

        const fixture = page.getByTestId('collapse-long-duration');
        const trigger = fixture.getByTestId('timeline-handoff-trigger');
        const preview = fixture.getByTestId('timeline-handoff-preview');
        const timestamp = fixture.getByTestId('timeline-handoff-timestamp');
        const duration = fixture.getByTestId('timeline-handoff-duration');

        await expect(timestamp).toHaveText('15th November 2023, 12:14pm');
        // The timestamp carries `truncate`, so matching text alone does not prove it fits.
        expect(await timestamp.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
        await expect(duration).toHaveText('1h 5m');

        const triggerBox = await readBox(trigger);
        const previewBox = await readBox(preview, (box) =>
          expect(box.height).toBeLessThanOrEqual(41)
        );
        const timeBox = await readBox(timestamp);
        const durationBox = await readBox(duration);

        // Stacked: the meta row starts at or below the preview's bottom edge.
        expect(timeBox.y).toBeGreaterThanOrEqual(previewBox.y + previewBox.height - 1);
        // Right-anchored: the duration's right edge sits on the content's right edge (bar padding-right, ±1).
        const barPadding = parseFloat(
          await trigger.evaluate((el) => getComputedStyle(el).paddingRight)
        );
        expect(
          Math.abs(rightEdge(durationBox) - (rightEdge(triggerBox) - barPadding))
        ).toBeLessThanOrEqual(1);
        // Timestamp and duration share one row (vertical centres within 1px), duration after the timestamp.
        const centreY = (box: Box) => box.y + box.height / 2;
        expect(Math.abs(centreY(durationBox) - centreY(timeBox))).toBeLessThanOrEqual(1);
        expect(durationBox.x).toBeGreaterThanOrEqual(rightEdge(timeBox) - 1);
        // Duration fully visible: inside the trigger and not clipped by its slot.
        expect(rightEdge(durationBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 1);
        // The timestamp sits inside the bar too.
        expect(rightEdge(timeBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 1);
        expect(
          await fixture
            .getByTestId('timeline-handoff-duration-slot')
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)
        ).toBe(true);

        await readBox(preview, (box) => expect(box.width).toBeGreaterThanOrEqual(120));
        expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        ).toBe(true);
      });
    }
  });

  test('stacks the handoff and plan meta below the content under 640px and sits beside it from 640px', async ({
    page,
  }) => {
    const handoff = page.getByTestId('collapse-normal').getByTestId('timeline-handoff-trigger');
    const handoffPreview = handoff.getByTestId('timeline-handoff-preview');
    const handoffMeta = handoff.getByTestId('timeline-handoff-meta');

    const plan = page.getByTestId('collapse-plan');
    const planTrigger = plan.getByTestId('timeline-plan-trigger');
    const planTitle = plan.getByTestId('timeline-plan-summary-title');
    const planPhases = plan.getByTestId('timeline-plan-summary-phases');
    // The plain meta has no test id: it is the trigger's last child. Its timestamp span carries the text and,
    // once stacked, ends at the bar's content right edge, so compare that span rather than the meta box.
    const planMeta = planTrigger.locator(':scope > :last-child');
    const planTime = planMeta.locator(':scope > span').first();

    await page.setViewportSize({ width: 639, height: 800 });
    const stackedHandoff = await readBox(handoff);
    const stackedPreview = await readBox(handoffPreview);
    const stackedHandoffMeta = await readBox(handoffMeta);
    expect(stackedHandoffMeta.y).toBeGreaterThanOrEqual(
      stackedPreview.y + stackedPreview.height - 1
    );
    expect(stackedHandoff.height).toBeLessThanOrEqual(84);

    const stackedPlan = await readBox(planTrigger, (box) =>
      expect(box.height).toBeLessThanOrEqual(84)
    );
    const stackedPhases = await readBox(planPhases);
    const stackedPlanMeta = await readBox(planMeta);
    const stackedPlanTime = await readBox(planTime);
    expect(stackedPlanMeta.y).toBeGreaterThanOrEqual(stackedPhases.y + stackedPhases.height - 1);
    // Right-anchored under the content: the timestamp ends at the bar's content right edge.
    const planPadding = parseFloat(
      await planTrigger.evaluate((el) => getComputedStyle(el).paddingRight)
    );
    expect(
      Math.abs(rightEdge(stackedPlanTime) - (rightEdge(stackedPlan) - planPadding))
    ).toBeLessThanOrEqual(1);
    expect(stackedPlan.height).toBeLessThanOrEqual(84);

    await page.setViewportSize({ width: 640, height: 800 });
    const sideHandoff = await readBox(handoff);
    const sidePreview = await readBox(handoffPreview);
    const sideHandoffMeta = await readBox(handoffMeta);
    expect(sideHandoffMeta.x).toBeGreaterThanOrEqual(rightEdge(sidePreview) - 1);
    expect(sideHandoff.height).toBeLessThanOrEqual(60);

    const sidePlan = await readBox(planTrigger, (box) =>
      expect(box.height).toBeLessThanOrEqual(64)
    );
    const sideTitle = await readBox(planTitle);
    const sidePlanMeta = await readBox(planMeta);
    expect(sidePlanMeta.x).toBeGreaterThanOrEqual(rightEdge(sideTitle) - 1);
    // Beside the title: the meta starts on the title's first line, not below it.
    expect(sidePlanMeta.y).toBeLessThan(sideTitle.y + sideTitle.height);
    expect(sidePlan.height).toBeLessThanOrEqual(64);
  });

  test(`puts the chip cluster above the preview and the stamp last`, async ({ page }) => {
    for (const width of [320, 375]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        const fixture = page.getByTestId('collapse-chips-stack');
        const header = fixture.getByTestId('timeline-message-header');
        const cluster = fixture.getByTestId('timeline-handoff-chips');
        const trigger = fixture.getByTestId('timeline-handoff-trigger');
        const preview = fixture.getByTestId('timeline-handoff-preview');
        const timestamp = fixture.getByTestId('timeline-handoff-timestamp');
        const agent = fixture.getByTestId('timeline-sender-agent');

        const headerBox = await readBox(header);
        const clusterBox = await readBox(cluster);
        const triggerBox = await readBox(trigger);
        const previewBox = await readBox(preview);
        const timeBox = await readBox(timestamp);
        const agentBox = await readBox(agent);

        // A chip's outer shell (its bordered parent) carries the chip's top and left edge.
        const docChipShell = fixture.getByTestId('handoff-document-chip').locator('xpath=..');
        const taskChipShell = cluster
          .getByRole('button', { name: 'View attached task' })
          .locator('xpath=..');
        const docChipBox = await readBox(docChipShell);
        const taskChipBox = await readBox(taskChipShell);
        const stripBox = await readBox(cluster.getByTestId('message-file-attachments'));

        // Gaps: the cluster's border box touches the header, and its `max-sm:pt-2` puts the first
        // chip 8px lower. The bar's `py-2` puts the preview 8px under the cluster.
        expect(Math.abs(clusterBox.y - (headerBox.y + headerBox.height))).toBeLessThanOrEqual(1);
        expect(Math.abs(docChipBox.y - (headerBox.y + headerBox.height) - 8)).toBeLessThanOrEqual(
          1
        );
        expect(Math.abs(triggerBox.y - (clusterBox.y + clusterBox.height))).toBeLessThanOrEqual(1);
        expect(Math.abs(previewBox.y - (clusterBox.y + clusterBox.height) - 8)).toBeLessThanOrEqual(
          1
        );

        // Order: cluster, preview, timestamp, then the harness · model line.
        expect(clusterBox.y + clusterBox.height).toBeLessThanOrEqual(previewBox.y);
        expect(timeBox.y).toBeGreaterThanOrEqual(previewBox.y + previewBox.height - 1);
        expect(agentBox.y).toBeGreaterThanOrEqual(timeBox.y + timeBox.height - 1);

        // The 16px indent lines the chips up with the preview text.
        expect(Math.abs(docChipBox.x - clusterBox.x - 16)).toBeLessThanOrEqual(1);
        expect(Math.abs(docChipBox.x - previewBox.x)).toBeLessThanOrEqual(1);

        // Order inside the cluster: document chip, task chip, file strip.
        expect(docChipBox.y).toBeLessThanOrEqual(taskChipBox.y);
        expect(taskChipBox.y).toBeLessThanOrEqual(stripBox.y);

        // No horizontal overflow.
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        ).toBe(true);
      });
    }
  });

  test('keeps the chip cluster below the summary bar from 640px', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    const fixture = page.getByTestId('collapse-chips-stack');
    const trigger = fixture.getByTestId('timeline-handoff-trigger');
    const cluster = fixture.getByTestId('timeline-handoff-chips');
    const preview = fixture.getByTestId('timeline-handoff-preview');

    const triggerBox = await readBox(trigger);
    const clusterBox = await readBox(cluster);
    const previewBox = await readBox(preview);

    // Desktop order stays bar then chips, and the border boxes touch as before.
    expect(Math.abs(clusterBox.y - (triggerBox.y + triggerBox.height))).toBeLessThanOrEqual(1);
    // The 16px indent still aligns the chips with the preview text.
    const docChipShell = fixture.getByTestId('handoff-document-chip').locator('xpath=..');
    const docChipBox = await readBox(docChipShell);
    expect(Math.abs(docChipBox.x - clusterBox.x - 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(docChipBox.x - previewBox.x)).toBeLessThanOrEqual(1);
  });

  test('leaves the chip cluster outside the row button', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = page.getByTestId('collapse-chips-stack');
    const cluster = fixture.getByTestId('timeline-handoff-chips');
    const chip = fixture.getByRole('button', { name: 'View attached task' });

    expect(await cluster.evaluate((el) => el.closest('button') === null)).toBe(true);

    await expect(chip).toHaveCount(1);
    await chip.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('timeline-handoff-dialog')).toHaveCount(0);
    await expect(fixture.getByTestId('timeline-handoff-trigger')).toHaveAttribute(
      'aria-haspopup',
      'dialog'
    );
  });

  test('shows the duration and the full date in the summary bar on desktop', async ({ page }) => {
    const trigger = page.getByTestId('collapse-normal').getByTestId('timeline-handoff-trigger');
    await expect(trigger.getByTestId('timeline-handoff-duration')).toBeVisible();
    await expect(trigger.getByTestId('timeline-handoff-duration')).toHaveText('4m 12s');
    await expect(trigger).toContainText('15th November 2023');
  });

  test('uses the theme hover and text tokens', async ({ page }) => {
    const fixture = page.getByTestId('collapse-normal');
    const trigger = fixture.getByTestId('timeline-handoff-trigger');
    const preview = fixture.getByTestId('timeline-handoff-preview');

    // Light, not hovered: preview uses the secondary text token.
    await expect(preview).toHaveCSS('color', 'rgb(82, 82, 82)');
    await trigger.hover();
    await expect(trigger).toHaveCSS('background-color', 'rgb(229, 229, 229)');

    await page.getByTestId('theme-dark-toggle').click();
    await page.mouse.move(0, 0);
    await expect(preview).toHaveCSS('color', 'rgb(161, 161, 170)');
    await trigger.hover();
    await expect(trigger).toHaveCSS('background-color', 'rgb(39, 39, 42)');

    // Dark popup surface is the dark --chatroom-bg-primary token (#09090b).
    await trigger.click();
    await expect(page.getByTestId('timeline-handoff-dialog')).toHaveCSS(
      'background-color',
      'rgb(9, 9, 11)'
    );
  });

  test('leaves the eager control expanded', async ({ page }) => {
    const fixture = page.getByTestId('eager-control');

    await expect(fixture.getByTestId('timeline-handoff-trigger')).toHaveCount(0);
    await expect(fixture.getByTestId('timeline-message-footer')).toBeVisible();
  });

  test.describe('with motion allowed', () => {
    test.use({ contextOptions: { reducedMotion: 'no-preference' } });

    test('animates the dialog in and closes it', async ({ page }) => {
      await triggerFor(page, 'collapse-normal').click();

      const popup = page.getByTestId('timeline-handoff-dialog');
      await expect(popup).toBeVisible();
      await expect(popup).not.toHaveCSS('animation-name', 'none');

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  });

  test('aligns the timestamp right edge and duration slot across bars at 1280px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const withDuration = page
      .getByTestId('collapse-normal')
      .getByTestId('timeline-handoff-trigger');
    const withoutDuration = page
      .getByTestId('collapse-empty')
      .getByTestId('timeline-handoff-trigger');
    await expect(withDuration.getByTestId('timeline-handoff-duration')).toHaveText('4m 12s');
    await expect(withoutDuration.getByTestId('timeline-handoff-duration')).toHaveCount(0);

    const timeA = await readBox(withDuration.getByTestId('timeline-handoff-timestamp'));
    const timeB = await readBox(withoutDuration.getByTestId('timeline-handoff-timestamp'));
    const slotA = await readBox(withDuration.getByTestId('timeline-handoff-duration-slot'));
    const slotB = await readBox(withoutDuration.getByTestId('timeline-handoff-duration-slot'));
    expect(Math.abs(rightEdge(timeA) - rightEdge(timeB))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(slotA.x - slotB.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(slotA.width - slotB.width)).toBeLessThanOrEqual(0.5);
  });

  test('right-anchors the stacked duration and the no-duration timestamp at 320px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const withDuration = page
      .getByTestId('collapse-normal')
      .getByTestId('timeline-handoff-trigger');
    const withoutDuration = page
      .getByTestId('collapse-empty')
      .getByTestId('timeline-handoff-trigger');
    await expect(withDuration.getByTestId('timeline-handoff-duration')).toHaveText('4m 12s');
    await expect(withoutDuration.getByTestId('timeline-handoff-duration')).toHaveCount(0);

    const padding = (trigger: Locator) =>
      trigger.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight));
    const barA = await readBox(withDuration);
    const barB = await readBox(withoutDuration);
    const timeA = await readBox(withDuration.getByTestId('timeline-handoff-timestamp'));
    const durationA = await readBox(withDuration.getByTestId('timeline-handoff-duration'));
    const timeB = await readBox(withoutDuration.getByTestId('timeline-handoff-timestamp'));

    // The duration ends flush with the content right edge, and the timestamp sits before it.
    expect(
      Math.abs(rightEdge(durationA) - (rightEdge(barA) - (await padding(withDuration))))
    ).toBeLessThanOrEqual(1);
    expect(durationA.x).toBeGreaterThanOrEqual(rightEdge(timeA) - 0.5);
    // No duration: the empty slot is display:none below sm, so the timestamp itself is flush right.
    expect(
      Math.abs(rightEdge(timeB) - (rightEdge(barB) - (await padding(withoutDuration))))
    ).toBeLessThanOrEqual(1);
  });

  test('aligns the eager footer timestamp with and without a duration', async ({ page }) => {
    for (const width of [320, 375, 1280]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        const plain = page.getByTestId('eager-control').getByTestId('timeline-handoff-timestamp');
        const withDuration = page
          .getByTestId('eager-long-harness')
          .getByTestId('timeline-handoff-timestamp');
        await expect(
          page.getByTestId('eager-long-harness').getByTestId('timeline-handoff-duration')
        ).toHaveText('1m 2s');

        expect(
          Math.abs(rightEdge(await readBox(plain)) - rightEdge(await readBox(withDuration)))
        ).toBeLessThanOrEqual(0.5);
      });
    }
  });

  test('keeps the model visible beside a 64-character harness in the eager footer', async ({
    page,
  }) => {
    for (const width of [320, 375, 1280]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        const agentRow = page
          .getByTestId('eager-long-harness')
          .getByTestId('timeline-footer-agent-row');
        await expect(agentRow.getByTestId('timeline-sender-agent-harness')).toHaveText(
          LONG_HARNESS
        );
        const model = agentRow.getByTestId('timeline-sender-agent-model');
        await expect(model).toHaveText(LONG_MODEL);

        const modelBox = await readBox(model);
        const rowBox = await readBox(agentRow);
        expect(modelBox.width).toBeGreaterThanOrEqual(60);
        expect(rightEdge(modelBox)).toBeLessThanOrEqual(rightEdge(rowBox) + 0.5);
        expect(await agentRow.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
      });
    }
  });

  test('keeps a 100h duration inside its slot at 1280px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const huge = page.getByTestId('collapse-huge-duration').getByTestId('timeline-handoff-trigger');
    const normal = page.getByTestId('collapse-empty').getByTestId('timeline-handoff-trigger');
    await expect(huge.getByTestId('timeline-handoff-duration')).toHaveText('100h 10m');
    await expect(huge.getByTestId('timeline-handoff-duration')).toHaveAttribute(
      'title',
      'Time since last user message or handoff: 100h 10m'
    );
    // The slot clips an over-wide value instead of growing: the ellipsis rule is computed
    // style, so this fails if the slot loses `truncate` even when the width stays 7ch.
    const durationSlot = huge.getByTestId('timeline-handoff-duration-slot');
    await expect(durationSlot).toHaveCSS('text-overflow', 'ellipsis');
    await expect(durationSlot).toHaveCSS('overflow-x', 'hidden');

    const slotHuge = await readBox(huge.getByTestId('timeline-handoff-duration-slot'));
    const slotNormal = await readBox(normal.getByTestId('timeline-handoff-duration-slot'));
    expect(Math.abs(slotHuge.width - slotNormal.width)).toBeLessThanOrEqual(0.5);
    const timeHuge = await readBox(huge.getByTestId('timeline-handoff-timestamp'));
    const timeNormal = await readBox(normal.getByTestId('timeline-handoff-timestamp'));
    expect(Math.abs(rightEdge(timeHuge) - rightEdge(timeNormal))).toBeLessThanOrEqual(0.5);
    expect(await huge.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
  });

  test(`renders 100h 10m unclipped on the stacked row`, async ({ page }) => {
    for (const width of [375, 320]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        const huge = page
          .getByTestId('collapse-huge-duration')
          .getByTestId('timeline-handoff-trigger');
        const duration = huge.getByTestId('timeline-handoff-duration');
        const slot = huge.getByTestId('timeline-handoff-duration-slot');
        await expect(duration).toHaveText('100h 10m');
        await expect(duration).toHaveAttribute(
          'title',
          'Time since last user message or handoff: 100h 10m'
        );
        await expect(slot).toHaveCSS('overflow-x', 'visible');

        const durationBox = await readBox(duration);
        const slotBox = await readBox(slot);
        const triggerBox = await readBox(huge);
        expect(slotBox.width).toBeGreaterThanOrEqual(durationBox.width - 0.5);
        const barPadding = parseFloat(
          await huge.evaluate((el) => getComputedStyle(el).paddingRight)
        );
        expect(
          Math.abs(rightEdge(durationBox) - (rightEdge(triggerBox) - barPadding))
        ).toBeLessThanOrEqual(1);
        expect(await huge.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        ).toBe(true);
      });
    }
  });

  test(`shows the agent line beside a 64-character harness in the summary bar`, async ({
    page,
  }) => {
    for (const width of [1280, 767, 641]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        const trigger = page
          .getByTestId('collapse-long-harness')
          .getByTestId('timeline-handoff-trigger');
        const line = trigger.getByTestId('timeline-sender-agent');
        const model = trigger.getByTestId('timeline-sender-agent-model');
        await expect(line).toBeVisible();
        await expect(trigger.getByTestId('timeline-sender-agent-harness')).toHaveText(LONG_HARNESS);
        await expect(model).toHaveText(LONG_MODEL);

        const modelBox = await readBox(model);
        const triggerBox = await readBox(trigger);
        expect(modelBox.width).toBeGreaterThanOrEqual(60);
        expect(rightEdge(modelBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 0.5);
        expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
      });
    }
  });

  test('keeps the bar harness on its 12ch budget up to md and its 16ch budget from md', async ({
    page,
  }) => {
    const trigger = page
      .getByTestId('collapse-long-harness')
      .getByTestId('timeline-handoff-trigger');
    const line = trigger.getByTestId('timeline-sender-agent');
    const harness = trigger.getByTestId('timeline-sender-agent-harness');

    // Read the cap as computed pixels: the same font serves every width, so no ch metric is hard-coded.
    const cap = async (width: number) => {
      await page.setViewportSize({ width, height: 800 });
      await expect(line).toBeVisible();
      const maxWidth = await harness.evaluate((el) => parseFloat(getComputedStyle(el).maxWidth));
      expect(Number.isFinite(maxWidth)).toBe(true);
      return maxWidth;
    };

    const base = await cap(375);
    // The 640-767px band keeps that same budget: showing the line adds no new cap there.
    expect(await cap(641)).toBe(base);
    expect(await cap(767)).toBe(base);
    // From md the harness may grow, as before.
    expect(await cap(1280)).toBeGreaterThan(base);
  });

  test(`shows the agent line on the stacked summary bar`, async ({ page }) => {
    for (const width of [320, 375]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });

        const trigger = page
          .getByTestId('collapse-long-harness')
          .getByTestId('timeline-handoff-trigger');
        const line = trigger.getByTestId('timeline-sender-agent');
        const harness = trigger.getByTestId('timeline-sender-agent-harness');
        const model = trigger.getByTestId('timeline-sender-agent-model');
        const meta = trigger.getByTestId('timeline-handoff-meta');
        const timeRow = meta.locator(':scope > :first-child');

        // The reported symptom: the second meta line rendered nothing on mobile.
        await expect(line).toBeVisible();
        await expect(harness).toHaveText(LONG_HARNESS);
        await expect(model).toHaveText(LONG_MODEL);

        const lineBox = await readBox(line);
        const metaBox = await readBox(meta);
        const timeBox = await readBox(timeRow);
        const triggerBox = await readBox(trigger);
        const modelBox = await readBox(model);

        // Stacked under the time row and right-anchored with the meta column.
        expect(lineBox.y).toBeGreaterThanOrEqual(timeBox.y + timeBox.height - 1);
        expect(Math.abs(rightEdge(lineBox) - rightEdge(metaBox))).toBeLessThanOrEqual(1);
        // The model keeps a readable width inside the bar.
        expect(modelBox.width).toBeGreaterThanOrEqual(60);
        expect(rightEdge(modelBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 1);
        // No horizontal overflow, in the bar or in the page.
        expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        ).toBe(true);
      });
    }
  });

  test(
    'collapses a plan to one compact bar that opens the plan dialog',
    { tag: [TAG_MAIN] },
    async ({ page }) => {
      for (const width of [1280, 375, 320]) {
        await test.step(`${width}px`, async () => {
          await page.setViewportSize({ width, height: 800 });

          const fixture = page.getByTestId('collapse-plan');
          const row = fixture.getByTestId('timeline-team-message');
          const trigger = fixture.getByTestId('timeline-plan-trigger');
          const title = fixture.getByTestId('timeline-plan-summary-title');
          const phases = fixture.getByTestId('timeline-plan-summary-phases');

          // One summary button: no handoff bar, no markdown body and no dialog until the bar is opened.
          await expect(row).toHaveAttribute('data-message-type', 'plan');
          await expect(fixture.getByTestId('timeline-handoff-trigger')).toHaveCount(0);
          await expect(trigger).toHaveAttribute('aria-label', 'Show full plan: Ship the plan row');
          await expect(page.getByTestId('timeline-plan-body')).toHaveCount(0);
          await expect(page.getByRole('dialog')).toHaveCount(0);

          // Title and phase overview render from the parsed fixture.
          await expect(title).toHaveText('Ship the plan row');
          await expect(phases).toContainText('2 phases');
          await expect(phases).toContainText('P1');
          await expect(phases).toContainText('Schema');
          await expect(phases).toContainText('Render');

          // Compact geometry. Below 640px the meta stacks under the content (measured 75px); side by side it is
          // 55px. The caps leave a few px of slack, not a whole extra line.
          const stacked = width < 640;
          const triggerBox = await readBox(trigger, (box) =>
            expect(box.height).toBeLessThanOrEqual(stacked ? 84 : 64)
          );
          const titleBox = await readBox(title);
          const phasesBox = await readBox(phases, (box) =>
            expect(box.height).toBeLessThanOrEqual(33)
          );
          const metaBox = await readBox(trigger.locator(':scope > :last-child'));
          if (stacked) {
            // Stacked: the plain meta sits below the phases overview.
            expect(metaBox.y).toBeGreaterThanOrEqual(phasesBox.y + phasesBox.height - 1);
            // Right-anchored: the plain meta spans the content width, so its right edge is the content's right edge.
            const planPadding = parseFloat(
              await trigger.evaluate((el) => getComputedStyle(el).paddingRight)
            );
            expect(
              Math.abs(rightEdge(metaBox) - (rightEdge(triggerBox) - planPadding))
            ).toBeLessThanOrEqual(1);
          } else {
            // Side by side: the plain meta starts right of the title.
            expect(metaBox.x).toBeGreaterThanOrEqual(rightEdge(titleBox) - 1);
          }
          // The header may wrap below the breakpoint, so the whole row gets a looser cap.
          await readBox(row, (box) => expect(box.height).toBeLessThanOrEqual(140));

          // Nothing overflows the bar horizontally: the bar scrolls by no width and the text stays inside its right edge.
          expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
          expect(rightEdge(titleBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 0.5);
          expect(rightEdge(phasesBox)).toBeLessThanOrEqual(rightEdge(triggerBox) + 0.5);

          // Click opens the full plan; initial focus lands in the dialog body.
          await trigger.click();
          await expect(
            page.getByRole('dialog', { name: 'Full plan from specifier' })
          ).toBeVisible();
          await expect(page.getByTestId('timeline-plan-body')).toBeVisible();
          await expect(page.getByTestId('timeline-handoff-dialog-body')).toBeFocused();

          // Escape closes the dialog and returns focus to the bar.
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);
          await expect(trigger).toBeFocused();
        });
      }
    }
  );

  test('keeps the stacked bars the same height in dark mode at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const handoff = page.getByTestId('collapse-normal').getByTestId('timeline-handoff-trigger');
    const plan = page.getByTestId('collapse-plan').getByTestId('timeline-plan-trigger');
    const duration = handoff.getByTestId('timeline-handoff-duration');

    const lightHandoff = await readBox(handoff);
    const lightPlan = await readBox(plan);

    await page.getByTestId('theme-dark-toggle').click();
    await page.mouse.move(0, 0);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    const darkHandoff = await readBox(handoff);
    const darkPlan = await readBox(plan);
    expect(Math.abs(darkHandoff.height - lightHandoff.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(darkPlan.height - lightPlan.height)).toBeLessThanOrEqual(0.5);
    await expect(duration).toBeVisible();
    await expect(duration).toHaveText('4m 12s');
  });
});
