import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

const WORKING_DIR = '/e2e/model-presets';
const HOSTNAME = 'e2e-model-presets';
const PRESET_NAME = 'Deep work';
const FIRST_MODEL = 'claude-opus-4-8';
const SECOND_MODEL = 'claude-sonnet-4-6';

/** A room plus its connected machine, workspace and two configured agents. */
async function seedRoom(page: Page) {
  const sessionId: SessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  const machineId = await seedConnectedMachine(client, sessionId, {
    hostname: HOSTNAME,
    idPrefix: 'e2e-presets',
  });
  const workspace = await client.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir: WORKING_DIR,
    hostname: HOSTNAME,
    registeredBy: HOSTNAME,
  });

  for (const role of ['planner', 'builder']) {
    await client.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspace,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: FIRST_MODEL,
      workingDir: WORKING_DIR,
    });
  }

  return { client, sessionId, chatroomId, machineId, workspace };
}

/** Opens the room and closes the setup checklist so the sidebar is interactive. */
async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  const dialog = page.getByRole('dialog').first();
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
  if ((await close.count()) > 0) await close.first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('preset-trigger')).toBeVisible({ timeout: 15_000 });
}

const presetTrigger = (page: Page) => page.getByTestId('preset-trigger');

test.describe('Model presets', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('saves, updates, marks and deletes a preset without touching agent configuration', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const { client, sessionId, chatroomId, machineId, workspace } = await seedRoom(page);
    await openRoom(page, chatroomId);

    // Save the current configuration under a name.
    await expect(presetTrigger(page)).toHaveText(/No preset/);
    await presetTrigger(page).click();
    await page.getByTestId('preset-save-new').click();
    await page.getByTestId('preset-name-input').fill(PRESET_NAME);
    await page.getByTestId('preset-save-submit').click();

    await expect(presetTrigger(page)).toHaveText(PRESET_NAME);
    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'false');
    await expect(page.getByTestId('preset-save-changes')).toHaveCount(0);

    // The active preset survives a reload.
    await openRoom(page, chatroomId);
    await expect(presetTrigger(page)).toHaveText(PRESET_NAME);

    // Change one agent by hand: the marker and the save shortcut appear.
    await client.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspace,
      role: 'planner',
      machineId,
      agentHarness: 'opencode-sdk',
      model: SECOND_MODEL,
      workingDir: WORKING_DIR,
    });

    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'true');
    await expect(page.getByTestId('preset-save-changes')).toBeVisible();

    // Save changes updates the active preset and clears the marker.
    await page.getByTestId('preset-save-changes').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('preset-save-submit')).toHaveText('Update preset');
    await page.getByTestId('preset-save-submit').click();
    await expect(page.getByTestId('preset-save-changes')).toHaveCount(0);
    await expect(presetTrigger(page)).toHaveAttribute('data-modified', 'false');

    // Delete keeps every agent's current harness and model.
    const builderRow = page.getByTestId('agent-sidebar-row-builder');
    // Use textContent so the snapshot matches toHaveText (no CSS uppercase or line breaks).
    const modelTextBeforeDelete = (await builderRow.textContent()) ?? '';

    await presetTrigger(page).click();
    await page.getByTestId(`preset-delete-${PRESET_NAME}`).click();
    await expect(page.getByRole('alertdialog')).toContainText(`Delete preset “${PRESET_NAME}”?`);
    await page.getByTestId('preset-delete-confirm').click();

    await expect(presetTrigger(page)).toHaveText(/No preset/);
    await expect(page.getByTestId(`preset-delete-${PRESET_NAME}`)).toHaveCount(0);
    await expect(builderRow).toHaveText(modelTextBeforeDelete);
  });
});
