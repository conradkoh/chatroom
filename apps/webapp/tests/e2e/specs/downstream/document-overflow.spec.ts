import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

/**
 * Regression evidence for: "extremely long links cause the x-axis to be scrollable
 * [in a rendered document]; we should ensure that they wrap nicely to the next line."
 *
 * The offender is the inline-code workspace-path button (`WorkspaceFileLinkButton`):
 * an inline-block whose `overflow-wrap` resolved to `break-word`, which does not shrink
 * its min-content width, so a long path rendered wider than the viewer's content box and
 * the scrollable document body (`overflow-y-auto` ⇒ computed `overflow-x: auto`) scrolled.
 *
 * The URL, table and fenced-code cases were already green before the fix and must stay
 * green; the workspace-path cases and the feed case were red and are the loop the fix
 * turns green. Every assertion here measures layout, which is why this spec — not a jsdom
 * unit test — is the seam that can see the defect at all.
 */

const TITLE_BASE = 'Overflow probe';
/** Widths a rendered document must survive below the `sm` breakpoint. */
const NARROW_WIDTHS = [390, 430, 500, 560] as const;
/** 86 characters — the longest unbroken token in the PRD the reporter named. */
const PRD_LENGTH_PATH =
  'apps/webapp/src/modules/chatroom/lib/messageExport/buildMessageMarkdownDownload.ts';
/** 153 characters — the same shape, wide enough to overflow the 732 px desktop content box. */
const VERY_LONG_PATH = `apps/webapp/src/modules/chatroom/${'x'.repeat(100)}/deeply/nested/file.ts`;
const LONG_URL = `https://example.com/docs/deployment/runbook/${'a'.repeat(120)}?token=${'b'.repeat(40)}`;
const LONG_URL_2 = `https://example.com/notes/${'c'.repeat(130)}`;
const LONG_URL_3 = `https://example.com/table/${'d'.repeat(130)}`;
const LONG_URL_4 = `https://example.com/code/${'e'.repeat(130)}`;

function probeContent(title: string, inlineCodeToken: string) {
  return [
    `# ${title}`,
    '',
    '## A — plain paragraph with a long bare URL',
    '',
    `Read the deployment notes at ${LONG_URL} before you continue.`,
    '',
    '## B — markdown link with a long URL',
    '',
    `See [the deployment runbook](${LONG_URL_2}) for details.`,
    '',
    '## C — list item with a long URL',
    '',
    `- ${LONG_URL_3}`,
    '',
    `- text before the token ${LONG_URL_3} and text after it`,
    '',
    '## D — table cell with a long URL and a fenced code block',
    '',
    '| Source | URL |',
    '| --- | --- |',
    `| docs | ${LONG_URL_3} |`,
    '',
    '```bash',
    `echo ${LONG_URL_4}`,
    '```',
    '',
    '## E — inline-code workspace path in a sentence',
    '',
    `A row renders two lines — \`${inlineCodeToken}\` — so the session learns that a document exists.`,
  ].join('\n');
}

async function seed(page: Page, content: string, feedMessage = 'Render the probe document.') {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
  // Answer the Trio migration prompt so the existing setup-dialog flow is unchanged.
  await client.mutation(api.chatrooms.dismissTrioMigrationPrompt, { sessionId, chatroomId });
  // Anchor the conversation page first: with no active task the user message is written
  // directly (a later user message would queue behind the handoff's task).
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: feedMessage,
    type: 'message',
  });
  // The publish guard requires an active task for the publishing role; a coordinator
  // handoff to product-manager creates exactly that pending task.
  const handoff = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'coordinator',
    targetRole: 'product-manager',
    content: 'Publish the probe document.',
  });
  expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);
  await client.mutation(api.documents.publish, {
    sessionId,
    chatroomId,
    senderRole: 'product-manager',
    kind: 'note',
    content,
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
}

async function openDocument(page: Page, title: string) {
  const row = page
    .locator('[data-testid="timeline-team-message"][data-message-type="document"]')
    .filter({ has: page.getByTestId('timeline-document-label').filter({ hasText: title }) });
  await expect(row).toHaveCount(1);
  await row.getByTestId('timeline-document-trigger').click();
  await expect(page.getByTestId('document-markdown')).toBeVisible();
}

/** The viewer body is the element that scrolls: `overflow-y-auto` computes `overflow-x: auto`. */
async function measureViewerBody(page: Page) {
  return page.evaluate(() => {
    const modalBody = document.querySelector('[data-slot="fixed-modal-body"]') as HTMLElement;
    const markdown = document.querySelector('[data-testid="document-markdown"]') as HTMLElement;
    const style = getComputedStyle(modalBody);
    return {
      modalBodyClientWidth: modalBody.clientWidth,
      modalBodyScrollWidth: modalBody.scrollWidth,
      modalBodyOverflowX: style.overflowX,
      markdownClientWidth: markdown.clientWidth,
      markdownScrollWidth: markdown.scrollWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
      pageClientWidth: document.documentElement.clientWidth,
    };
  });
}

/**
 * The workspace-path link button. A bare `button` selector inside the viewer is ambiguous: the
 * probe's fenced code block also renders a "Copy code" button.
 */
function workspacePathButton(page: Page, path: string) {
  return page.getByRole('button', { name: path, exact: true });
}

/** The exact characters a reader copies out of the rendered element. */
async function copiedTextOf(locator: Locator): Promise<string> {
  return locator.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const text = selection?.toString() ?? '';
    selection?.removeAllRanges();
    return text;
  });
}

test.describe('Document viewer horizontal overflow', { tag: [TAG_DOWNSTREAM] }, () => {
  test('an inline-code path does not make the viewer scroll sideways at narrow widths', async ({
    authenticatedPage: page,
  }) => {
    const title = `${TITLE_BASE}: prd-length path`;
    const { chatroomId } = await seed(page, probeContent(title, PRD_LENGTH_PATH));
    await openRoom(page, chatroomId);

    for (const width of NARROW_WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await openDocument(page, title);

      const measured = await measureViewerBody(page);
      expect(
        measured.modalBodyScrollWidth,
        `viewer body at ${width}px: scrollWidth ${measured.modalBodyScrollWidth} vs clientWidth ${measured.modalBodyClientWidth} (overflow-x: ${measured.modalBodyOverflowX})`
      ).toBeLessThanOrEqual(measured.modalBodyClientWidth);
      expect(measured.pageScrollWidth, `page at ${width}px`).toBeLessThanOrEqual(
        measured.pageClientWidth
      );

      // Wrapping must not insert or drop characters: the rendered path still copies whole.
      expect(
        await copiedTextOf(workspacePathButton(page, PRD_LENGTH_PATH)),
        `copied path at ${width}px`
      ).toBe(PRD_LENGTH_PATH);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('a very long inline-code path wraps instead of making the viewer scroll on desktop', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const title = `${TITLE_BASE}: very long path`;
    const { chatroomId } = await seed(page, probeContent(title, VERY_LONG_PATH));
    await openRoom(page, chatroomId);
    await openDocument(page, title);

    const measured = await measureViewerBody(page);
    expect(
      measured.modalBodyScrollWidth,
      `viewer body scrollWidth ${measured.modalBodyScrollWidth} vs clientWidth ${measured.modalBodyClientWidth} (overflow-x: ${measured.modalBodyOverflowX})`
    ).toBeLessThanOrEqual(measured.modalBodyClientWidth);

    // The path wrapped onto the next line: the button is wider than nothing but taller than one line.
    const button = await workspacePathButton(page, VERY_LONG_PATH).evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        lineHeight: parseFloat(getComputedStyle(node).lineHeight),
      };
    });
    expect(button.width, JSON.stringify(button)).toBeLessThanOrEqual(measured.modalBodyClientWidth);
    expect(button.height, JSON.stringify(button)).toBeGreaterThan(button.lineHeight);
  });

  test('long URLs in a paragraph, a markdown link and a list item already wrap', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = `${TITLE_BASE}: urls only`;
    // 'no-path-here' is not a workspace path, so case E renders no button and no overflow.
    const { chatroomId } = await seed(page, probeContent(title, 'no-path-here'));
    await openRoom(page, chatroomId);
    await openDocument(page, title);

    const measured = await measureViewerBody(page);
    expect(measured.modalBodyScrollWidth).toBeLessThanOrEqual(measured.modalBodyClientWidth);
    expect(measured.markdownScrollWidth).toBeLessThanOrEqual(measured.markdownClientWidth);
    expect(measured.pageScrollWidth).toBeLessThanOrEqual(measured.pageClientWidth);
  });

  test('a table and a fenced code block scroll inside themselves, not the viewer body', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = `${TITLE_BASE}: table and code`;
    const { chatroomId } = await seed(page, probeContent(title, 'no-path-here'));
    await openRoom(page, chatroomId);
    await openDocument(page, title);

    const scrollers = await page.evaluate(() => {
      const markdown = document.querySelector('[data-testid="document-markdown"]') as HTMLElement;
      const nodes: (HTMLElement | null)[] = [
        markdown.querySelector('table'),
        ...Array.from(markdown.querySelectorAll('pre')),
      ];
      return nodes
        .filter((node): node is HTMLElement => node !== null)
        .map((node) => ({
          tag: node.tagName.toLowerCase(),
          overflowX: getComputedStyle(node).overflowX,
          clientWidth: node.clientWidth,
          scrollWidth: node.scrollWidth,
        }));
    });
    expect(scrollers.length).toBeGreaterThan(0);
    expect(
      scrollers.some((node) => node.overflowX !== 'visible'),
      `no scroller owns its overflow: ${JSON.stringify(scrollers)}`
    ).toBe(true);

    const measured = await measureViewerBody(page);
    expect(measured.modalBodyScrollWidth).toBeLessThanOrEqual(measured.modalBodyClientWidth);
  });

  test('a long inline-code path in the conversation feed is not clipped', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = `${TITLE_BASE}: feed`;
    const { chatroomId } = await seed(
      page,
      probeContent(title, PRD_LENGTH_PATH),
      `Opening note: \`${VERY_LONG_PATH}\` — please keep it on one line if it fits.`
    );
    await openRoom(page, chatroomId);

    // The feed prose root carries `overflow-x-hidden`, so it clips instead of scrolling: the
    // overflow shows up as `scrollWidth > clientWidth` with no scrollbar to hint at it.
    const row = page.getByTestId('timeline-user-message').filter({ hasText: 'Opening note' });
    await expect(row).toBeVisible();
    const measured = await row.evaluate((node) => {
      const prose = node.querySelector('.prose') as HTMLElement;
      const button = prose.querySelector('button') as HTMLElement;
      return {
        proseClientWidth: prose.clientWidth,
        proseScrollWidth: prose.scrollWidth,
        buttonWidth: Math.round(button.getBoundingClientRect().width),
        proseWidth: Math.round(prose.getBoundingClientRect().width),
      };
    });
    expect(measured.proseScrollWidth, JSON.stringify(measured)).toBeLessThanOrEqual(
      measured.proseClientWidth
    );
    expect(measured.buttonWidth, JSON.stringify(measured)).toBeLessThanOrEqual(measured.proseWidth);
  });
});
