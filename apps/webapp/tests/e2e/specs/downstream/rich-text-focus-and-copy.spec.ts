import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

const RUNBOOK_LABEL = 'the deployment runbook';
const RUNBOOK_URL = 'https://example.com/docs/spec.html';
const TASK_LABEL = 'the task spec';
const TASK_URL = 'https://example.com/task/spec.html';
const DOC_MARKER = 'RT-DOC-MARKER';
const MESSAGE_CONTENT = `Read [${RUNBOOK_LABEL}](${RUNBOOK_URL}) and \`apps/webapp/src/foo.ts:42\` now.`;
const TASK_CONTENT = `Task body with [${TASK_LABEL}](${TASK_URL}) inside.`;
const DOCUMENT_CONTENT = [
  '# Rich text document',
  '',
  `${DOC_MARKER} with the doc body and [the doc link](https://example.com/doc/spec.html).`,
].join('\n');

type SeededRoom = {
  chatroomId: Id<'chatroom_rooms'>;
};

async function seedRoom(page: Page): Promise<SeededRoom> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: MESSAGE_CONTENT,
    type: 'message',
  });
  await client.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    createdBy: 'planner',
    content: TASK_CONTENT,
  });
  const handoff = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'planner',
    targetRole: 'product-manager',
    content: 'Publish the rich text document.',
  });
  expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);
  await client.mutation(api.documents.publish, {
    sessionId,
    chatroomId,
    senderRole: 'product-manager',
    kind: 'note',
    content: DOCUMENT_CONTENT,
  });
  return { chatroomId };
}

async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  const setupWorkspaceDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Setup Workspace' }) });
  const setupShown = await setupWorkspaceDialog
    .waitFor({ state: 'visible', timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (setupShown) {
    await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
    await expect(setupWorkspaceDialog).toHaveCount(0);
  }
  await expect(page.getByRole('region', { name: 'Message content' })).toBeVisible();
}

async function openDocument(page: Page) {
  const row = page
    .locator('[data-testid="timeline-team-message"][data-message-type="document"]')
    .first();
  await expect(row).toBeVisible();
  await row.getByTestId('timeline-document-trigger').click();
  await expect(page.getByRole('region', { name: 'Document content' })).toBeVisible();
}

function sidebarSection(page: Page, title: 'Current' | 'Queued') {
  const heading = page.getByText(new RegExp(`^${title} \\(\\d+\\)$`));
  return heading.locator('xpath=ancestor::section[1]');
}

async function openTaskModal(page: Page) {
  const current = sidebarSection(page, 'Current');
  const taskRow = current.locator('[role="button"]').filter({ hasText: 'Task body with' }).first();
  await expect(taskRow).toBeVisible();
  await taskRow.click();
  await expect(page.getByRole('button', { name: 'Edit task content' })).toBeVisible();
}

function timelineRegion(page: Page) {
  return page.getByRole('region', { name: 'Message content' });
}

function runbookLink(page: Page) {
  return page.getByRole('link', { name: RUNBOOK_LABEL }).first();
}

async function readSelection(page: Page): Promise<string> {
  return page.evaluate(() => window.getSelection()?.toString() ?? '');
}

async function grantClipboardAndRead(page: Page): Promise<string> {
  return page.evaluate(async () => navigator.clipboard.readText());
}

async function pressCopyKey(page: Page) {
  await page.keyboard.press('ControlOrMeta+c');
}

async function pressSelectAllKey(page: Page) {
  await page.keyboard.press('ControlOrMeta+a');
}

async function rightClickAtEnd(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, 'link should have a bounding box').toBeTruthy();
  const { x, y, width, height } = box!;
  await locator.page().mouse.click(x + width - 2, y + height / 2, { button: 'right' });
}

async function rightClickAtStart(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, 'link should have a bounding box').toBeTruthy();
  const { x, y, height } = box!;
  await locator.page().mouse.click(x + 4, y + height / 2, { button: 'right' });
}

async function dragInside(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, 'drag target should have a bounding box').toBeTruthy();
  const { x, y, width, height } = box!;
  const page = locator.page();
  // Start on a glyph: the first 2px of the text box resolve before the first glyph.
  await page.mouse.move(x + 4, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.55, y + height / 2, { steps: 8 });
  await page.mouse.up();
}

type FocusZone = { zone: 'inside' | 'guard' | 'escaped'; stop: string };

/**
 * Where focus sits relative to the open dialog. 'guard' is Base UI's visually hidden
 * focus guard: the trap moves focus off it on the next animation frame, so it is a
 * transient, sanctioned state. 'escaped' is any other element and is a real trap failure.
 */
async function readDialogFocusZone(dialog: Locator): Promise<FocusZone> {
  return dialog.evaluate((dialogElement): FocusZone => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return { zone: 'escaped', stop: 'no focused element' };
    if (dialogElement.contains(active)) {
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
}

async function expectBodyRing(locator: Locator) {
  const styles = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      boxShadow: style.boxShadow,
      accent: style.getPropertyValue('--chatroom-accent').trim(),
    };
  });
  expect(styles.boxShadow).not.toBe('none');
  expect(styles.boxShadow).toContain('2px');
  return styles;
}

test.describe('Read-only rich text focus and copy', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('R7-S2 Tab and Shift+Tab move focus through bodies and links in DOM order', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const region = timelineRegion(page);
    await region.focus();
    await expect(region).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(runbookLink(page)).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await expect(region).toBeFocused();
  });

  test('R7-S3 A focused body shows the inset or outer 2px accent focus ring', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const region = timelineRegion(page);
    await region.focus();
    const light = await expectBodyRing(region);
    expect(light.accent).toBe('#171717');

    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const dark = await expectBodyRing(region);
    expect(dark.accent).toBe('#fafafa');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
  });

  test('R7-S4 A focused link shows the 2px outer accent ring and an underline', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    await timelineRegion(page).focus();
    await page.keyboard.press('Tab');
    const link = runbookLink(page);
    await expect(link).toBeFocused();

    const readLinkStyles = () =>
      link.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          boxShadow: style.boxShadow,
          textDecorationLine: style.textDecorationLine,
          accent: style.getPropertyValue('--chatroom-accent').trim(),
        };
      });
    const light = await readLinkStyles();
    expect(light.boxShadow).not.toBe('none');
    expect(light.boxShadow).toContain('2px');
    expect(light.textDecorationLine).toContain('underline');
    expect(light.accent).toBe('#171717');

    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const dark = await readLinkStyles();
    expect(dark.boxShadow).not.toBe('none');
    expect(dark.boxShadow).toContain('2px');
    expect(dark.textDecorationLine).toContain('underline');
    expect(dark.accent).toBe('#fafafa');
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
  });

  test('R2-S1 Right-clicking an external anchor copies the complete destination URL', async ({
    authenticatedPage: page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    await rightClickAtEnd(runbookLink(page));
    await pressCopyKey(page);

    expect(await grantClipboardAndRead(page)).toBe(RUNBOOK_URL);
  });

  test('R3-S1 Right-clicking a link with a collapsed selection selects every visible character of the link block', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    await rightClickAtEnd(runbookLink(page));

    expect(await readSelection(page)).toBe(RUNBOOK_LABEL);
  });

  test('R4-S2 Right-clicking a link with a cross-boundary selection keeps that exact selection', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const expected = 'Read the dep';
    await page.evaluate(() => {
      const paragraph = document.querySelector('[aria-label="Message content"] p');
      const text = paragraph?.firstChild as Text | undefined;
      const link = paragraph?.querySelector('a');
      const linkText = link?.firstChild as Text | undefined;
      if (!text || !linkText) return;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(linkText, 7);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });

    // A native right-click outside the selection collapses it, so right-click inside it.
    await rightClickAtStart(runbookLink(page));

    expect(await readSelection(page)).toBe(expected);
  });

  test('R5-S1 Drag-selection that starts or ends inside a link covers the exact dragged text', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    const pagesBefore = page.context().pages().length;

    await dragInside(runbookLink(page));

    const selected = await readSelection(page);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.length).toBeLessThan(RUNBOOK_LABEL.length);
    expect(RUNBOOK_LABEL).toContain(selected);
    expect(page.context().pages().length).toBe(pagesBefore);
  });

  test('R5-S2 Cmd/Ctrl+C with a non-collapsed selection copies the exact selected text', async ({
    authenticatedPage: page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    await dragInside(runbookLink(page));
    const selected = await readSelection(page);
    expect(selected.length).toBeGreaterThan(0);

    await pressCopyKey(page);
    expect(await grantClipboardAndRead(page)).toBe(selected);
  });

  test('R5-S4 Double-click word selection and triple-click block selection keep native selection', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const marker = page.getByText('Read ', { exact: false }).first();
    const box = await marker.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.dblclick(box!.x + 8, box!.y + box!.height / 2);
    const word = await readSelection(page);
    expect(word.length).toBeGreaterThan(0);
    expect(RUNBOOK_LABEL).not.toBe(word);

    await page.mouse.click(box!.x + 8, box!.y + box!.height / 2, { clickCount: 3 });
    const block = await readSelection(page);
    expect(block.length).toBeGreaterThan(word.length);
  });

  test('R6-S2 A drag-selection gesture that releases over a link does not activate the link', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const workspaceLink = timelineRegion(page).getByRole('button', {
      name: 'apps/webapp/src/foo.ts:42',
    });
    await dragInside(workspaceLink);

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(workspaceLink).toBeVisible();
  });

  test('R6-S9 Enter or Space on a focused nested link activates the link and does not enter edit mode', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    await openTaskModal(page);

    const wrapper = page.getByRole('button', { name: 'Edit task content' });
    await wrapper.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Edit task content' })).toBeVisible();

    const link = page.getByRole('link', { name: TASK_LABEL });
    await link.focus();
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await page.keyboard.press('Enter');
    const popup = await popupPromise;
    await popup.close();

    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit task content' })).toBeVisible();
  });

  test('R6-S10 Tab moves focus from the wrapper to its links without entering edit mode', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    await openTaskModal(page);

    const wrapper = page.getByRole('button', { name: 'Edit task content' });
    await wrapper.focus();
    await page.keyboard.press('Tab');

    await expect(page.getByRole('link', { name: TASK_LABEL })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  });

  test('R7-S8 An open modal focus trap keeps Tab inside the modal', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    await openDocument(page);

    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab');
      // Settle before the next press. A press that lands on the guard is bounced back
      // inside one animation frame; a second Tab sent before that frame would leave the
      // guard and read as an escape. Polling retries until focus is inside.
      await expect
        .poll(() => readDialogFocusZone(dialog), {
          message: `focus after Tab press ${index + 1}`,
        })
        .toMatchObject({ zone: 'inside' });
    }
  });

  test('R8-S1 Cmd/Ctrl+C on a focused link with a collapsed selection copies the complete link target', async ({
    authenticatedPage: page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const link = runbookLink(page);
    await link.focus();
    await pressCopyKey(page);

    expect(await grantClipboardAndRead(page)).toBe(RUNBOOK_URL);
    expect(page.context().pages().length).toBe(1);
  });

  test('R8-S3 Cmd/Ctrl+A on a focused body selects all text of that body only', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    await openDocument(page);

    const region = page.getByRole('region', { name: 'Document content' });
    await region.focus();
    await pressSelectAllKey(page);

    const selected = await readSelection(page);
    expect(selected).toContain(DOC_MARKER);
    expect(selected).not.toContain('Version');
  });

  test('At 390x844 the body and link focus rings are visible and the page has no horizontal overflow', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    const region = timelineRegion(page);
    await region.focus();
    await expectBodyRing(region);

    await page.keyboard.press('Tab');
    const link = runbookLink(page);
    await expect(link).toBeFocused();
    const boxShadow = await link.evaluate((element) => getComputedStyle(element).boxShadow);
    expect(boxShadow).not.toBe('none');

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });

  test('R4-S4 Right-clicking blank space between blocks keeps the selection unchanged', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);

    await dragInside(runbookLink(page));
    const selected = await readSelection(page);
    expect(selected.length).toBeGreaterThan(0);
    // Blank space inside the read-only body, below the paragraph block.
    const bodyBox = await timelineRegion(page).boundingBox();
    expect(bodyBox).toBeTruthy();
    await page.mouse.click(bodyBox!.x + 4, bodyBox!.y + bodyBox!.height - 4, {
      button: 'right',
    });

    expect(await readSelection(page)).toBe(selected);
  });

  test('R6-S6 A selection gesture or non-collapsed selection inside a click-to-edit wrapper does not enter edit mode and keeps the selection', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedRoom(page);
    await openRoom(page, chatroomId);
    await openTaskModal(page);

    const wrapper = page.getByRole('button', { name: 'Edit task content' });
    // Drag the body text, not the wrapper's padding, so the gesture selects text.
    await dragInside(wrapper.locator('p').first());

    const selected = await readSelection(page);
    expect(selected.length).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
    await expect(wrapper).toBeVisible();
  });
});
