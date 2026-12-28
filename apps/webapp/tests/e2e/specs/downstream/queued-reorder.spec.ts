import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

type QueueEntry = { _id: string; content: string };

function sidebarSection(page: Page, title: 'Current' | 'Queued') {
  const heading = page.getByText(new RegExp(`^${title} \\(\\d+\\)$`));
  return heading.locator('xpath=ancestor::section[1]');
}

function contents(queue: QueueEntry[]): string[] {
  return queue.map((entry) => entry.content);
}

type Seeded = {
  client: ConvexHttpClient;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  byContent: Map<string, string>;
};

/** Server queue order, as message contents. */
async function queuedContents({ client, sessionId, chatroomId }: Seeded): Promise<string[]> {
  return contents(
    (await client.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    })) as QueueEntry[]
  );
}

/**
 * Creates an isolated chatroom with one active task and queues Message A, B, C
 * in that order. `enqueueMessageAtFront` prepends, so the API calls run C → B → A.
 */
async function seedQueue(page: Page): Promise<Seeded> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  await client.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    createdBy: 'planner',
    content: 'Active task so new messages queue',
  });

  for (const content of ['Message C', 'Message B', 'Message A']) {
    await client.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content,
    });
  }

  const queue = (await client.query(api.messages.listQueued, {
    sessionId,
    chatroomId,
  })) as QueueEntry[];
  expect(contents(queue)).toEqual(['Message A', 'Message B', 'Message C']);

  return {
    client,
    sessionId,
    chatroomId,
    byContent: new Map(queue.map((entry) => [entry.content, entry._id])),
  };
}

/** Opens the chatroom page and dismisses the first-run workspace dialog. */
async function openChatroom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  const setupWorkspaceDialog = page.getByRole('dialog');
  await expect(
    setupWorkspaceDialog.getByRole('heading', { name: 'Setup Workspace' })
  ).toBeVisible();
  await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
  await expect(setupWorkspaceDialog).toHaveCount(0);
}

function queuedRowIds(page: Page) {
  return sidebarSection(page, 'Queued')
    .locator('[data-queued-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-queued-id')));
}

const listDialog = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Queued Messages' });

/** The sidebar copy of the rows stays mounted behind the backdrop: always scope to the dialog. */
function dialogQueuedRowIds(page: Page): Promise<(string | null)[]> {
  return listDialog(page)
    .locator('[data-queued-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-queued-id')));
}

type Point = { x: number; y: number };

/** Viewport centre of a locator, and a point 2 px below a row's top edge (the `before` slot). */
async function centerOf(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  expect(box, 'locator must have a box').not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

async function aboveRow(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  expect(box, 'row must have a box').not.toBeNull();
  return { x: box!.x + 10, y: box!.y + 2 };
}

/**
 * A real touch drag through CDP: press, hold past the app's hold threshold, move
 * in interpolated steps, release. The Playwright mouse API and `hasTouch: true`
 * cannot produce this; only `Input.dispatchTouchEvent` sends a touch pointer.
 */
async function touchDrag(
  page: Page,
  from: Point,
  to: Point,
  { holdMs = 700, steps = 10 }: { holdMs?: number; steps?: number } = {}
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const touchPoint = (point: Point) => [{ x: point.x, y: point.y, id: 0 }];

  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: touchPoint(from),
  });
  await page.waitForTimeout(holdMs);
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: touchPoint({
        x: from.x + ((to.x - from.x) * step) / steps,
        y: from.y + ((to.y - from.y) * step) / steps,
      }),
    });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test.describe('Queued message reordering', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test(
    'moves the last queued message to the front with the keyboard',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const { client, sessionId, chatroomId, byContent } = await seedQueue(page);
      await openChatroom(page, chatroomId);

      const queuedSection = sidebarSection(page, 'Queued');
      await expect(queuedSection.getByText('Message C', { exact: true })).toBeVisible();

      const handleC = page.getByTestId(`queued-reorder-handle-${byContent.get('Message C')}`);
      await handleC.focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Space');

      await expect
        .poll(
          async () =>
            contents(
              (await client.query(api.messages.listQueued, {
                sessionId,
                chatroomId,
              })) as QueueEntry[]
            ),
          { timeout: 10_000 }
        )
        .toEqual(['Message C', 'Message A', 'Message B']);

      await expect
        .poll(() => queuedRowIds(page), { timeout: 10_000 })
        .toEqual([
          byContent.get('Message C'),
          byContent.get('Message A'),
          byContent.get('Message B'),
        ]);
    }
  );

  test('moves the last queued message above the first by dragging its handle', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId, byContent } = await seedQueue(page);
    await openChatroom(page, chatroomId);

    const queuedSection = sidebarSection(page, 'Queued');
    await expect(queuedSection.getByText('Message C', { exact: true })).toBeVisible();

    await page.dragAndDrop(
      `[data-testid="queued-reorder-handle-${byContent.get('Message C')}"]`,
      `[data-testid="queued-row-${byContent.get('Message A')}"]`,
      { targetPosition: { x: 10, y: 2 } }
    );

    await expect
      .poll(
        async () =>
          contents(
            (await client.query(api.messages.listQueued, {
              sessionId,
              chatroomId,
            })) as QueueEntry[]
          ),
        { timeout: 10_000 }
      )
      .toEqual(['Message C', 'Message A', 'Message B']);
  });
});

/**
 * A touch pointer can never start a native HTML5 drag: the browser does not
 * dispatch `dragstart` from a finger. Touch reorders through the pointer
 * press-and-hold path instead, so these cases drive real touch input through CDP.
 * `hasTouch: true` keeps the run in a touch-capable environment; it does not send
 * touch input on its own, which is why the mouse API passed here for so long.
 *
 * `draggable` stays `true` here on purpose: a coarse primary pointer does not rule
 * out a mouse or trackpad (PR #1880).
 */
test.describe('Queued message reordering with a touch pointer', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 }, hasTouch: true });

  test('reorders the last queued message in the sidebar with a touch press-and-hold', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedQueue(page);
    await openChatroom(page, seeded.chatroomId);

    const queuedSection = sidebarSection(page, 'Queued');
    await expect(queuedSection.getByText('Message C', { exact: true })).toBeVisible();

    const handleC = queuedSection.getByTestId(
      `queued-reorder-handle-${seeded.byContent.get('Message C')}`
    );
    await expect(handleC).toHaveAttribute('draggable', 'true');

    await touchDrag(
      page,
      await centerOf(handleC),
      await aboveRow(queuedSection.getByTestId(`queued-row-${seeded.byContent.get('Message A')}`))
    );

    await expect
      .poll(() => queuedContents(seeded), { timeout: 10_000 })
      .toEqual(['Message C', 'Message A', 'Message B']);
    await expect
      .poll(() => queuedRowIds(page), { timeout: 10_000 })
      .toEqual([
        seeded.byContent.get('Message C'),
        seeded.byContent.get('Message A'),
        seeded.byContent.get('Message B'),
      ]);
  });

  test('reorders the last queued message in the modal with a touch press-and-hold', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedQueue(page);
    await openChatroom(page, seeded.chatroomId);

    // The composer strip opens the full list. The sidebar copy behind the backdrop
    // stays mounted, so every locator below is scoped to the dialog.
    await page.getByRole('button', { name: /3 queued messages/ }).click();
    const dialog = listDialog(page);
    await expect(dialog).toBeVisible();

    const handleC = dialog.getByTestId(
      `queued-reorder-handle-${seeded.byContent.get('Message C')}`
    );
    await expect(handleC).toHaveAttribute('draggable', 'true');

    await touchDrag(
      page,
      await centerOf(handleC),
      await aboveRow(dialog.getByTestId(`queued-row-${seeded.byContent.get('Message A')}`))
    );

    await expect
      .poll(() => queuedContents(seeded), { timeout: 10_000 })
      .toEqual(['Message C', 'Message A', 'Message B']);
    await expect
      .poll(() => dialogQueuedRowIds(page), { timeout: 10_000 })
      .toEqual([
        seeded.byContent.get('Message C'),
        seeded.byContent.get('Message A'),
        seeded.byContent.get('Message B'),
      ]);
  });

  test('does not reorder when the finger moves before the hold', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seedQueue(page);
    await openChatroom(page, seeded.chatroomId);

    const queuedSection = sidebarSection(page, 'Queued');
    await expect(queuedSection.getByText('Message C', { exact: true })).toBeVisible();

    const handleC = queuedSection.getByTestId(
      `queued-reorder-handle-${seeded.byContent.get('Message C')}`
    );
    const start = await centerOf(handleC);

    // Press, move 30 px up inside the hold threshold, release. That is a scroll
    // intent, not a drag.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: start.x, y: start.y, id: 0 }],
    });
    for (const offset of [10, 20, 30]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: start.x, y: start.y - offset, id: 0 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();

    await page.waitForTimeout(1_000);
    expect(await queuedContents(seeded)).toEqual(['Message A', 'Message B', 'Message C']);
    expect(await queuedRowIds(page)).toEqual([
      seeded.byContent.get('Message A'),
      seeded.byContent.get('Message B'),
      seeded.byContent.get('Message C'),
    ]);
    await expect(page.getByTestId('queued-move-up')).toHaveCount(0);
  });
});
