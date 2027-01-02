import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';

import { expect, test } from '../../fixtures/downstream.fixture';
import { readSessionId } from '../../support/chatroom-seed';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { expectFooterPinned, WIZARD_VIEWPORTS } from '../../support/wizard-layout';
import {
  claimGitCloneCommand,
  openWorkspaceStep,
  seedConnectedMachine,
} from '../../support/wizard-seed';

/** One unbroken token, wide enough to exceed the step at 390 px. */
function longToken(prefix: string, length = 200): string {
  return `${prefix}${'x'.repeat(length)}`;
}

const LONG_REPO_URL = `https://github.com/example/${longToken('repo-')}.git`;
const LONG_CLONE_PATH = `/tmp/e2e-wizard/${longToken('clone-')}`;
const LONG_FOLDER_PATH = `/tmp/${longToken('folder-')}`;
const LONG_CLONE_ERROR = `${longToken('fatal-')}\nremotes/origin/main ${'error output '.repeat(20)}`;

const AGENTS_FOLDER = '/tmp/e2e-wizard-agents-layout';
/** Over the backend's 1024-character guard, so `createWithWorkspace` fails and sets `createError`. */
const OVERLONG_FOLDER_PATH = `/tmp/${'x'.repeat(1100)}`;

/**
 * The workspace step's top block (offline notice, create error, tabs) is unbounded and sits above
 * the tab panel, so these tests use content long enough to expose any squeeze.
 */
test.describe('New chatroom wizard steps layout', { tag: [TAG_DOWNSTREAM] }, () => {
  test('clone tab keeps the footer pinned with a long repository URL', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('textbox', { name: 'Repository URL' }).fill(LONG_REPO_URL);
        await page.getByRole('textbox', { name: 'Clone to' }).fill(LONG_CLONE_PATH);

        await expectFooterPinned(page, viewport, 'clone idle (long URL)', [
          page.getByRole('button', { name: 'Clone' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('clone tab keeps the footer pinned after a failure with a long detail', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        const client = new ConvexHttpClient(getConvexUrl());
        const machineId = await seedConnectedMachine(client, sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('textbox', { name: 'Repository URL' }).fill(LONG_REPO_URL);
        await page.getByRole('textbox', { name: 'Clone to' }).fill(LONG_CLONE_PATH);
        await page.getByRole('button', { name: 'Clone' }).click();

        const command = await claimGitCloneCommand(client, sessionId, machineId);
        await client.mutation(api.gitCloneRequests.reportResult, {
          sessionId,
          machineId,
          requestId: command.requestId,
          status: 'failed',
          errorCode: 'auth',
          errorMessage: LONG_CLONE_ERROR,
        });

        await expect(
          page.getByText(/Authentication failed\. Check that this machine has access/)
        ).toBeVisible({ timeout: 15_000 });
        // Render the long `<pre>` detail, which is collapsed by default.
        await page.locator('[data-slot="setup-step-body"] summary').click();

        await expectFooterPinned(page, viewport, 'clone failed (long detail)', [
          page.getByRole('button', { name: 'Try again' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('existing-folder tab keeps the footer pinned with a long path', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('tab', { name: 'Existing folder' }).click();
        await page.getByLabel('Folder path').fill(LONG_FOLDER_PATH);

        await expectFooterPinned(page, viewport, 'existing folder (long path)', [
          page.getByRole('button', { name: 'Create chatroom' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('folder picker modal keeps Cancel and Select on screen', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('button', { name: 'Browse' }).click();

        const dialog = page.getByTestId('folder-picker-dialog');
        await expect(dialog).toBeVisible();

        // The browser lives in the dialog, never in the step body.
        await expect(
          page.locator('[data-slot="setup-step-body"] [data-slot="remote-folder-browser"]')
        ).toHaveCount(0);

        // Cancel and Select are on screen without scrolling.
        for (const action of [
          dialog.getByRole('button', { name: 'Cancel' }),
          dialog.getByRole('button', { name: 'Select' }),
        ]) {
          await expect(action).toBeVisible();
          const box = await action.boundingBox();
          expect(box, 'picker action should have a bounding box').not.toBeNull();
          expect(box!.y, 'picker action starts inside the viewport').toBeGreaterThanOrEqual(0);
          expect(
            box!.y + box!.height,
            'picker action bottom is inside the viewport'
          ).toBeLessThanOrEqual(viewport.height);
        }

        // Exactly one tagged scroll region: the folder list body. The breadcrumb <nav> has no
        // data-slot and scrolls horizontally by design (overflow-x-auto), so it cannot match here.
        const taggedScrollOwners = await dialog.evaluate((el) =>
          Array.from(el.querySelectorAll<HTMLElement>('[data-slot]'))
            .filter((node) => ['auto', 'scroll'].includes(getComputedStyle(node).overflowY))
            .map((node) => node.getAttribute('data-slot'))
        );
        expect(taggedScrollOwners).toEqual(['remote-folder-browser-body']);

        // ...and nothing else may scroll vertically, with or without a listing loaded: the list <ul>
        // overflows visibly by design and is scrolled by the body, so only real scroll containers
        // count, and only vertical overflow means a second region.
        const otherVerticalScrollOwners = await dialog.evaluate((el) => {
          const body = el.querySelector('[data-slot="remote-folder-browser-body"]');
          return Array.from(el.querySelectorAll<HTMLElement>('*'))
            .filter(
              (node) =>
                node !== body && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)
            )
            .filter((node) => node.scrollHeight > node.clientHeight + 1)
            .map((node) => node.getAttribute('data-slot') ?? node.tagName.toLowerCase());
        });
        expect(
          otherVerticalScrollOwners,
          'only the folder list body may scroll vertically inside the picker'
        ).toEqual([]);

        // The picker adds no page-level scroll while it is open.
        const mainOverflow = await page
          .locator('main[data-scroll-region]')
          .evaluate((el) => el.scrollHeight - el.clientHeight);
        expect(mainOverflow, 'the page should not scroll behind the picker').toBe(0);

        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);

        await expectFooterPinned(page, viewport, 'picker closed', [
          page.getByRole('button', { name: 'Clone' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('agents step keeps the footer pinned', async ({ authenticatedPage: page }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('tab', { name: 'Existing folder' }).click();
        await page.getByLabel('Folder path').fill(AGENTS_FOLDER);
        await page.getByRole('button', { name: 'Create chatroom' }).click();

        // The chatroom exists from here on; the team and agent rows load into the step body.
        const openChatroom = page.getByRole('button', { name: 'Open chatroom' });
        await expect(openChatroom).toBeVisible({ timeout: 30_000 });

        await expectFooterPinned(page, viewport, 'agents', [
          openChatroom,
          page.getByRole('button', { name: 'Start Agents' }),
        ]);

        // Every preset offers opt-in (ephemeral) roles; only their cards carry the wizard-only hint.
        const optionalHints = page.getByTestId('optional-role-hint');
        await expect(optionalHints.first()).toBeVisible({ timeout: 30_000 });
        await expect(optionalHints.first()).toHaveText(
          'Optional role: choose a harness and model to start it.'
        );

        // The default team is Trio v2: ten cards with reviewer, and no verifier card.
        const cardRoles = page.getByText(
          /^(coordinator|prime|refine|product-manager|architect|prompt-engineer|researcher|triage|reviewer|uiux-engineer)$/
        );
        await expect(cardRoles).toHaveCount(10);
        await expect(page.getByText('verifier', { exact: true })).toHaveCount(0);
      });
    }
  });

  test('workspace step keeps the footer pinned when creating fails', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        await page.getByRole('tab', { name: 'Existing folder' }).click();
        await page.getByLabel('Folder path').fill(OVERLONG_FOLDER_PATH);
        await page.getByRole('button', { name: 'Create chatroom' }).click();

        // The wizard stays on the step and shows the create error above the tabs.
        // Scope to `main` so Next.js's route announcer (also role=alert) cannot match.
        await expect(page.locator('main').getByRole('alert')).toBeVisible({ timeout: 15_000 });

        await expectFooterPinned(page, viewport, 'workspace (create error)', [
          page.getByRole('button', { name: 'Create chatroom' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('workspace step keeps the footer pinned when the machine goes offline', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of WIZARD_VIEWPORTS) {
      const label = `${viewport.name} (${viewport.width}x${viewport.height})`;
      const hostname = `e2e-host-${viewport.name.replace(' ', '-')}`;
      await test.step(label, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sessionId = await readSessionId(page);
        const client = new ConvexHttpClient(getConvexUrl());
        const machineId = await seedConnectedMachine(client, sessionId, { hostname });
        await openWorkspaceStep(page, hostname);

        // A graceful daemon shutdown flips the connection state the workspace step reports.
        await client.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
        await expect(page.getByText(/is offline/)).toBeVisible({ timeout: 15_000 });

        await expectFooterPinned(page, viewport, 'workspace (offline notice)', [
          page.getByRole('button', { name: 'Clone' }),
          page.getByRole('button', { name: 'Back' }),
        ]);
      });
    }
  });

  test('folder picker modal keeps its actions on screen on a short landscape phone', async ({
    authenticatedPage: page,
  }) => {
    const landscape = { width: 844, height: 390 };
    await page.setViewportSize(landscape);
    const sessionId = await readSessionId(page);
    await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId);
    await openWorkspaceStep(page);

    await page.getByRole('button', { name: 'Browse' }).click();
    const dialog = page.getByTestId('folder-picker-dialog');
    await expect(dialog).toBeVisible();

    // 90dvh of 390 px is 351 px; allow 1 px for rounding.
    const box = await dialog.boundingBox();
    expect(box, 'the dialog should have a bounding box').not.toBeNull();
    expect(box!.height).toBeLessThanOrEqual(Math.ceil(landscape.height * 0.9) + 1);

    for (const action of [
      dialog.getByRole('button', { name: 'Cancel' }),
      dialog.getByRole('button', { name: 'Select' }),
    ]) {
      await expect(action).toBeVisible();
      const actionBox = await action.boundingBox();
      expect(actionBox!.y).toBeGreaterThanOrEqual(0);
      expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(landscape.height);
    }

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });
});
