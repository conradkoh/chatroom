import { expect, test, type Page } from '@playwright/test';

import { TAG_DOWNSTREAM, mainFlowTag } from '../../support/tags';

const WIDTHS = [360, 1280] as const;

async function waitForHarnessReady(page: Page): Promise<void> {
  await expect(page.getByTestId('timeline-handoff-collapse-harness')).toHaveAttribute(
    'data-ready',
    'true'
  );
}

async function readHeadingColor(page: Page, fixtureId: string, heading: string): Promise<string> {
  return page
    .getByTestId(fixtureId)
    .getByRole('heading', { name: heading })
    .evaluate((element) => getComputedStyle(element).color);
}

test.describe('User reply sections', { tag: [TAG_DOWNSTREAM] }, () => {
  // The fixtures render a fixed 15th November 2023 date; pin the browser timezone
  // so no assertion depends on the CI host.
  test.use({ timezoneId: 'UTC', contextOptions: { reducedMotion: 'reduce' } });

  test.beforeEach(async ({ page }) => {
    await page.goto('/test/timeline-handoff-collapse');
    await waitForHarnessReady(page);
  });

  for (const width of WIDTHS) {
    // The 1280px case runs in the pull-request `@main` gate; the 360px case runs nightly.
    const widthTags = mainFlowTag(width === 1280);

    test(
      `renders the outcome first, then Decisions and Risks at ${width}px`,
      { tag: widthTags },
      async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        const fixture = page.getByTestId('user-reply');
        const view = fixture.getByTestId('user-reply-view');

        await expect(view).toHaveCount(1);
        await expect(fixture.getByTestId('user-reply-decisions')).toBeVisible();
        await expect(fixture.getByTestId('user-reply-risks')).toBeVisible();

        const order = await view.evaluate((root) => {
          const outcome = root.querySelector('[data-testid="user-reply-outcome"]');
          const decisions = root.querySelector('[data-testid="user-reply-decisions"]');
          const risks = root.querySelector('[data-testid="user-reply-risks"]');
          if (!outcome || !decisions || !risks) return 'missing';
          return [outcome, decisions, risks]
            .sort((left, right) =>
              left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
            )
            .map((node) => node.getAttribute('data-testid'))
            .join(',');
        });
        expect(order).toBe('user-reply-outcome,user-reply-decisions,user-reply-risks');

        const firstChild = await view.evaluate((root) =>
          root.firstElementChild?.getAttribute('data-testid')
        );
        expect(firstChild).toBe('user-reply-outcome');

        const severities = await fixture
          .getByTestId('user-reply-risks')
          .locator('[data-severity]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-severity')));
        expect(severities[0]).toBe('high');
        expect(severities.at(-1)).toBe('medium');

        const decisionsColor = await readHeadingColor(page, 'user-reply', 'Decisions');
        const risksColor = await readHeadingColor(page, 'user-reply', 'Risks');
        expect(decisionsColor).not.toBe(risksColor);

        await page.getByTestId('theme-dark-toggle').click();
        await expect(page.locator('html')).toHaveClass(/dark/);

        const darkDecisionsColor = await readHeadingColor(page, 'user-reply', 'Decisions');
        const darkRisksColor = await readHeadingColor(page, 'user-reply', 'Risks');
        expect(darkDecisionsColor).not.toBe(decisionsColor);
        expect(darkRisksColor).not.toBe(risksColor);
        expect(darkDecisionsColor).not.toBe(darkRisksColor);
      }
    );

    test(
      `omits empty sections and keeps everything inside the row at ${width}px`,
      { tag: widthTags },
      async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });

        const risksOnly = page.getByTestId('user-reply-risks-only');
        await expect(risksOnly.getByTestId('user-reply-risks')).toBeVisible();
        await expect(risksOnly.getByTestId('user-reply-decisions')).toHaveCount(0);

        const outcomeOnly = page.getByTestId('user-reply-outcome-only');
        await expect(outcomeOnly.getByTestId('user-reply-outcome')).toContainText(
          'Decisions and risks'
        );
        await expect(outcomeOnly.getByTestId('user-reply-decisions')).toHaveCount(0);
        await expect(outcomeOnly.getByTestId('user-reply-risks')).toHaveCount(0);

        const widths = await Promise.all(
          ['user-reply', 'user-reply-risks-only', 'user-reply-outcome-only'].map((fixtureId) =>
            page
              .getByTestId(fixtureId)
              .getByTestId('user-reply-view')
              .evaluate((view) => ({
                scrollWidth: view.scrollWidth,
                clientWidth: view.clientWidth,
              }))
          )
        );
        for (const box of widths) {
          expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
        }

        const citations = page.getByTestId('user-reply').getByTestId('user-reply-citations');
        await expect(citations).toContainText(/^Full report: /);
      }
    );
  }

  test('keeps the first outcome line and the citation footer inside the row at 360px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const fixture = page.getByTestId('user-reply');

    const rowBox = await fixture.boundingBox();
    const outcomeBox = await fixture.getByTestId('user-reply-outcome').boundingBox();
    const risksBox = await fixture.getByTestId('user-reply-risks').boundingBox();
    const citationsBox = await fixture.getByTestId('user-reply-citations').boundingBox();

    expect(rowBox).not.toBeNull();
    expect(outcomeBox).not.toBeNull();
    expect(risksBox).not.toBeNull();
    expect(citationsBox).not.toBeNull();

    const row = rowBox!;
    const outcome = outcomeBox!;
    const risks = risksBox!;
    const citations = citationsBox!;

    // The shared row header is 32px tall; 8px header margin and 12px body padding
    // place the first outcome line 52px below the row top.
    expect(outcome.y - row.y).toBeLessThanOrEqual(52);
    expect(citations.y + citations.height).toBeGreaterThan(risks.y + risks.height);
    expect(citations.y + citations.height).toBeLessThanOrEqual(row.y + row.height);
  });
});
