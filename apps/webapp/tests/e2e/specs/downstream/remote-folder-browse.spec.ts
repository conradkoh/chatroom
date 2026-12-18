import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { openWorkspaceStep, readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

const HOME = '/home/e2e';
const PROJECT = '/home/e2e/alpha';
const POLL_TIMEOUT_MS = 15_000;

/** Polls the daemon-side pending subscription until a browse request for `path` appears. */
async function claimPendingBrowse(
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string,
  path: string | null
) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const pending = await client.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    const match = pending.find((row) => row.path === path);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`No pending folder browse for ${String(path)} within ${POLL_TIMEOUT_MS} ms`);
}

function listing(path: string, parentPath: string, entries: { name: string }[]) {
  return {
    kind: 'listing' as const,
    path,
    parentPath,
    entries,
    dirCount: entries.length,
    fileCount: 0,
    hiddenCount: 0,
    complete: true,
  };
}

/** Polls the daemon-side pending subscription until the search request for `query` appears. */
async function claimPendingSearch(
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string,
  query: string
) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const pending = await client.query(api.folderBrowse.daemonPending, { sessionId, machineId });
    const match = pending.find((row) => row.request === 'search' && row.query === query);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`No pending folder search for ${query} within ${POLL_TIMEOUT_MS} ms`);
}

test.describe('Remote folder browse', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('browses the daemon filesystem in the folder picker dialog and selects a folder', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const machineId = await seedConnectedMachine(client, sessionId);
    await openWorkspaceStep(page);
    await page.getByRole('tab', { name: 'Existing folder' }).click();

    const browse = page.getByRole('button', { name: 'Browse' });
    const dialog = page.getByTestId('folder-picker-dialog');
    // Scoped inside the dialog: a browser rendered inline (no dialog around it) fails on the panel.
    const panel = dialog.locator('[data-slot="remote-folder-browser"]');

    // Readable only while the field is not behind the modal, so it is asserted before the click.
    await expect(browse).toHaveAttribute('aria-expanded', 'false');

    // Browse opens the picker as the chatroom modal; no native picker and no pickFolder command.
    // While the modal is open the wizard is `aria-hidden`, so nothing outside the dialog resolves by
    // role — the open state is the dialog itself, not the Browse button's aria-expanded.
    await browse.click();
    await expect(dialog).toBeVisible();
    await expect(panel).toBeVisible();
    // The browser is in the dialog, never in the step body, so an inline panel fails this spec.
    await expect(
      page.locator('[data-slot="setup-step-body"] [data-slot="remote-folder-browser"]')
    ).toHaveCount(0);

    // The test stands in for the daemon: answer the first (home) request.
    const opened = await claimPendingBrowse(client, sessionId, machineId, null);
    expect(
      await client.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId: opened.browseId,
        navSeq: opened.navSeq,
        result: listing(HOME, '/home', [{ name: 'alpha' }, { name: 'beta' }]),
      })
    ).toEqual({ outcome: 'applied' });

    await expect(panel.getByRole('button', { name: 'alpha' })).toBeVisible();

    // Navigate into a folder; the previous list stays while the request is pending.
    await panel.getByRole('button', { name: 'alpha' }).click();
    const navigated = await claimPendingBrowse(client, sessionId, machineId, PROJECT);
    expect(navigated.navSeq).toBe(opened.navSeq + 1);
    expect(
      await client.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId: navigated.browseId,
        navSeq: navigated.navSeq,
        result: listing(PROJECT, HOME, [{ name: 'nested' }]),
      })
    ).toEqual({ outcome: 'applied' });

    // Select the current folder: the dialog closes, the input holds the path, the session is gone.
    await expect(panel.getByRole('button', { name: 'Select' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Select' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-slot="remote-folder-browser"]')).toHaveCount(0);
    await expect(page.getByLabel('Folder path')).toHaveValue(PROJECT);
    // The field is reachable again, so the closed state is readable once more.
    await expect(browse).toHaveAttribute('aria-expanded', 'false');
    await expect
      .poll(() => client.query(api.folderBrowse.get, { sessionId, browseId: opened.browseId }), {
        timeout: POLL_TIMEOUT_MS,
      })
      .toBeNull();

    // No native picker was requested: drain the inbox and assert no pickFolder command was queued.
    const claimedTypes: string[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const claimed = await client.mutation(api.daemon.machineCommandInbox.claimNext, {
        sessionId,
        machineId,
      });
      if (!claimed) break;
      claimedTypes.push(claimed.type);
      await client.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: claimed.commandId,
      });
    }
    expect(claimedTypes).not.toContain('daemon.pickFolder');
  });

  test('searches the machine from the folder picker and opens a folder result', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const machineId = await seedConnectedMachine(client, sessionId);
    await openWorkspaceStep(page);
    await page.getByRole('tab', { name: 'Existing folder' }).click();

    const browse = page.getByRole('button', { name: 'Browse' });
    const dialog = page.getByTestId('folder-picker-dialog');
    const panel = dialog.locator('[data-slot="remote-folder-browser"]');
    await browse.click();
    await expect(dialog).toBeVisible();
    await expect(panel).toBeVisible();

    // The test stands in for the daemon: answer the first (home) listing.
    const opened = await claimPendingBrowse(client, sessionId, machineId, null);
    expect(
      await client.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId: opened.browseId,
        navSeq: opened.navSeq,
        result: listing(HOME, '/home', [{ name: 'alpha' }]),
      })
    ).toEqual({ outcome: 'applied' });

    const searchInput = panel.getByRole('textbox', { name: 'Search folders' });
    await expect(searchInput).toHaveAttribute('placeholder', `Search in ${HOME}`);
    await searchInput.fill('alpha');
    await searchInput.press('Enter');

    // A submit sends one search request for the shown folder with the folder kind filter.
    const pending = await claimPendingSearch(client, sessionId, machineId, 'alpha');
    expect(pending).toMatchObject({
      request: 'search',
      path: HOME,
      query: 'alpha',
      kind: 'folder',
    });
    const scopeBar = panel.locator('[data-slot="remote-folder-browser-search-scope"]');
    await expect(scopeBar).toContainText(`Searching ${HOME} for “alpha”…`);
    await expect(panel.getByRole('button', { name: 'Select' })).toBeEnabled();

    const createdAt = new Date(2026, 10, 3, 12, 0, 0).getTime();
    const modifiedAt = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const dateFormat: Intl.DateTimeFormatOptions = {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    };
    expect(
      await client.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId: pending.browseId,
        navSeq: pending.navSeq,
        result: {
          kind: 'search',
          complete: true,
          truncated: false,
          results: [
            {
              name: 'alpha',
              path: `${HOME}/alpha`,
              parentPath: HOME,
              kind: 'folder',
              createdAt,
              modifiedAt,
            },
            {
              name: 'alpha-backup',
              path: `${HOME}/archive/alpha-backup`,
              parentPath: `${HOME}/archive`,
              kind: 'folder',
              createdAt: null,
              modifiedAt,
            },
          ],
        },
      })
    ).toEqual({ outcome: 'applied' });

    // Both rows show the parent path and times; a null created time shows the placeholder.
    const firstRow = panel.locator(`button[data-path="${HOME}/alpha"]`);
    const secondRow = panel.locator(`button[data-path="${HOME}/archive/alpha-backup"]`);
    await expect(firstRow).toBeVisible();
    await expect(firstRow).toContainText(
      `Created ${new Date(createdAt).toLocaleDateString('en-US', dateFormat)}`
    );
    await expect(firstRow).toContainText(
      `Modified ${new Date(modifiedAt).toLocaleDateString('en-US', dateFormat)}`
    );
    await expect(secondRow).toBeVisible();
    await expect(secondRow).toContainText(`${HOME}/archive`);
    await expect(secondRow).toContainText('Created unavailable');
    await expect(scopeBar).toContainText(`“alpha” in ${HOME}`);

    // Activating the first result leaves search mode and opens that folder in the picker.
    await firstRow.click();
    const navigated = await claimPendingBrowse(client, sessionId, machineId, `${HOME}/alpha`);
    expect(navigated.request).toBe('listing');
    expect(
      await client.mutation(api.folderBrowse.reportListing, {
        sessionId,
        machineId,
        browseId: navigated.browseId,
        navSeq: navigated.navSeq,
        result: listing(`${HOME}/alpha`, HOME, [{ name: 'nested' }]),
      })
    ).toEqual({ outcome: 'applied' });

    await expect(panel.getByRole('button', { name: 'nested' })).toBeVisible();
    await expect(panel).toContainText(`Folder: ${HOME}/alpha`);
    await expect(scopeBar).toHaveCount(0);
  });
});
